//! Stable per-installation device identity used to pair local PlayTime data with sync peers.

use ring::hmac::{HMAC_SHA256, Key, sign};
use ring::rand::{SecureRandom, SystemRandom};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

pub const PLAYTIME_APP_ID: &str = "5f8e2c1a-7d3b-4e9f-a6c2-3b1d9e0f4a7c";

fn parse_id(input: &str) -> Result<[u8; 16], String> {
    let input = input.trim().as_bytes();
    if input.len() != 32 && input.len() != 36 {
        return Err("expected 128-bit hexadecimal ID".to_owned());
    }
    let mut output = [0; 16];
    let mut high = None;
    let mut index = 0;
    for (position, byte) in input.iter().copied().enumerate() {
        if input.len() == 36 && matches!(position, 8 | 13 | 18 | 23) {
            if byte != b'-' {
                return Err("invalid UUID formatting".to_owned());
            }
            continue;
        }
        let value = (byte as char)
            .to_digit(16)
            .ok_or_else(|| "invalid hexadecimal ID".to_owned())? as u8;
        if let Some(high) = high.take() {
            output[index] = (high << 4) | value;
            index += 1;
        } else {
            high = Some(value);
        }
    }
    Ok(output)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn app_specific_id(machine_id_hex: &str, app_uuid: &str) -> Result<String, String> {
    let machine_id = parse_id(machine_id_hex)?;
    let app_id = parse_id(app_uuid)?;
    let signature = sign(&Key::new(HMAC_SHA256, &machine_id), &app_id);
    let mut id = [0; 16];
    id.copy_from_slice(&signature.as_ref()[..16]);
    id[6] = (id[6] & 0x0f) | 0x40;
    id[8] = (id[8] & 0x3f) | 0x80;
    Ok(hex(&id))
}

fn stored_id(path: &Path) -> Result<Option<String>, String> {
    match fs::read_to_string(path) {
        Ok(value) => {
            let parsed = parse_id(&value)?;
            Ok(Some(hex(&parsed)))
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("reading fallback device id: {error}")),
    }
}

pub fn local_device_id_with_fallback(root: &Path, fallback_file: &Path) -> Result<String, String> {
    let machine_id_path = root.join("etc/machine-id");
    if let Ok(machine_id) = fs::read_to_string(machine_id_path)
        && let Ok(id) = app_specific_id(&machine_id, PLAYTIME_APP_ID)
    {
        return Ok(id);
    }
    if let Some(id) = stored_id(fallback_file)? {
        return Ok(id);
    }

    let mut bytes = [0u8; 16];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "generating fallback device id failed".to_owned())?;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let id = hex(&bytes);
    if let Some(parent) = fallback_file
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        fs::create_dir_all(parent)
            .map_err(|error| format!("creating fallback directory: {error}"))?;
    }
    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(fallback_file)
    {
        Ok(mut file) => match file.write_all(id.as_bytes()) {
            Ok(()) => Ok(id),
            Err(error) => {
                drop(file);
                let _ = fs::remove_file(fallback_file);
                Err(format!("writing fallback device id: {error}"))
            }
        },
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            stored_id(fallback_file)?.ok_or_else(|| "fallback device id disappeared".to_owned())
        }
        Err(error) => Err(format!("creating fallback device id: {error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command;

    #[test]
    fn fixed_machine_id_matches_independent_vector() {
        assert_eq!(
            app_specific_id("00112233445566778899aabbccddeeff", PLAYTIME_APP_ID).unwrap(),
            "e2fae33baa1f459c9a4abc8deff1ea08"
        );
    }

    #[test]
    fn matches_systemd_when_available() {
        if !Path::new("/etc/machine-id").exists()
            || Command::new("systemd-id128")
                .arg("--version")
                .output()
                .is_err()
        {
            eprintln!("skipping systemd comparison: machine-id or systemd-id128 unavailable");
            return;
        }
        let machine_id = fs::read_to_string("/etc/machine-id").unwrap();
        for uuid in [
            PLAYTIME_APP_ID,
            "12345678-1234-4234-9234-123456789abc",
            "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        ] {
            let expected = Command::new("systemd-id128")
                .args(["machine-id", &format!("--app-specific={uuid}")])
                .output()
                .unwrap();
            assert!(expected.status.success());
            assert_eq!(
                app_specific_id(&machine_id, uuid).unwrap(),
                String::from_utf8(expected.stdout).unwrap().trim()
            );
        }
    }

    #[test]
    fn fallback_is_persisted_and_reused() {
        let dir = std::env::temp_dir().join(format!("playtime-device-id-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let fallback = dir.join("device-id");
        let first = local_device_id_with_fallback(&dir.join("missing-root"), &fallback).unwrap();
        assert_eq!(first.len(), 32);
        assert!(
            first
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
        );
        assert_eq!(
            local_device_id_with_fallback(&dir.join("missing-root"), &fallback).unwrap(),
            first
        );
        fs::remove_dir_all(dir).unwrap();
    }
}
