//! Syncthing config discovery and REST client.

use reqwest::{Client, Method, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashSet, fmt, fs, io, net::IpAddr, path::Path, time::Duration};

#[derive(Clone)]
pub struct SyncthingEndpoint {
    pub base_url: String,
    pub api_key: String,
}

impl fmt::Debug for SyncthingEndpoint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SyncthingEndpoint")
            .field("base_url", &self.base_url)
            .field("api_key", &"[REDACTED]")
            .finish()
    }
}

impl SyncthingEndpoint {
    pub fn discover(home: &Path, xdg_state_home: Option<&Path>) -> io::Result<Self> {
        let mut paths = vec![
            xdg_state_home
                .map_or_else(|| home.join(".local/state"), Path::to_path_buf)
                .join("syncthing/config.xml"),
            home.join(".config/syncthing/config.xml"),
        ];
        // SyncThingy documents both locations; Syncthing GTK's per-app XDG path is inferred from its Flatpak ID.
        for id in ["me.kozec.syncthingtk", "com.github.zocker_160.SyncThingy"] {
            paths.push(
                home.join(".var/app")
                    .join(id)
                    .join("config/syncthing/config.xml"),
            );
            paths.push(
                home.join(".var/app")
                    .join(id)
                    .join(".local/state/syncthing/config.xml"),
            );
        }
        for path in paths {
            if let Ok(xml) = fs::read_to_string(path) {
                if let Some(endpoint) = parse_config(&xml) {
                    return Ok(endpoint);
                }
            }
        }
        Err(io::Error::new(
            io::ErrorKind::NotFound,
            "Syncthing config with GUI API key not found",
        ))
    }

    fn client(&self) -> Result<Client, String> {
        let url = Url::parse(&self.base_url).map_err(|e| e.to_string())?;
        let loopback = url.host().is_some_and(|host| {
            let host = host.to_string();
            host.eq_ignore_ascii_case("localhost")
                || host
                    .trim_start_matches('[')
                    .trim_end_matches(']')
                    .parse::<IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        });
        Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .danger_accept_invalid_certs(url.scheme() == "https" && loopback)
            .build()
            .map_err(|e| e.to_string())
    }

    async fn request(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<(StatusCode, Value), String> {
        let client = self.client()?;
        let url = format!(
            "{}/{}",
            self.base_url.trim_end_matches('/'),
            path.trim_start_matches('/')
        );
        let mut request = client
            .request(method, url)
            .header("X-API-Key", &self.api_key);
        if let Some(body) = body {
            request = request.json(&body);
        }
        let response = request.send().await.map_err(|e| e.to_string())?;
        let status = response.status();
        let text = response.text().await.map_err(|e| e.to_string())?;
        let value = if text.is_empty() {
            Value::Null
        } else {
            match serde_json::from_str(&text) {
                Ok(value) => value,
                Err(_) => Value::String(text),
            }
        };
        Ok((status, value))
    }

    async fn json(&self, method: Method, path: &str, body: Option<Value>) -> Result<Value, String> {
        let (status, value) = self.request(method, path, body).await?;
        if !status.is_success() {
            return Err(format!("Syncthing {path}: HTTP {status}"));
        }
        Ok(value)
    }

    pub async fn status(&self) -> Result<String, String> {
        self.json(Method::GET, "/rest/system/status", None)
            .await?
            .get("myID")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(|| "Syncthing status missing myID".into())
    }

    pub async fn list_devices(&self) -> Result<Vec<Device>, String> {
        let me = self.status().await?;
        let devices: Vec<Device> =
            serde_json::from_value(self.json(Method::GET, "/rest/config/devices", None).await?)
                .map_err(|e| e.to_string())?;
        Ok(devices.into_iter().filter(|d| d.device_id != me).collect())
    }

    pub async fn ensure_folder(
        &self,
        folder_id: &str,
        label: &str,
        path: &Path,
        device_ids: &[String],
    ) -> Result<(), String> {
        let encoded = urlencoding_path(folder_id);
        let (status, mut folder) = self
            .request(
                Method::GET,
                &format!("/rest/config/folders/{encoded}"),
                None,
            )
            .await?;
        let devices: Vec<Value> = device_ids
            .iter()
            .map(|id| json!({"deviceID": id}))
            .collect();
        if status == StatusCode::NOT_FOUND {
            let mut defaults = self
                .json(Method::GET, "/rest/config/defaults/folder", None)
                .await?;
            let object = defaults
                .as_object_mut()
                .ok_or("Syncthing folder defaults were not an object")?;
            object.insert("id".into(), json!(folder_id));
            object.insert("label".into(), json!(label));
            object.insert("path".into(), json!(path));
            object.insert("devices".into(), json!(devices));
            self.json(Method::POST, "/rest/config/folders", Some(defaults))
                .await?;
            return Ok(());
        }
        if !status.is_success() {
            return Err(format!("Syncthing folder config: HTTP {status}"));
        }
        let object = folder
            .as_object_mut()
            .ok_or("Syncthing folder config was not an object")?;
        let existing_ids: HashSet<&str> = object
            .get("devices")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|device| device.get("deviceID").and_then(Value::as_str))
            .collect();
        let desired_ids: HashSet<&str> = device_ids.iter().map(String::as_str).collect();
        let desired_path = json!(path);
        if existing_ids != desired_ids || object.get("path") != Some(&desired_path) {
            self.json(
                Method::PATCH,
                &format!("/rest/config/folders/{encoded}"),
                Some(json!({"devices": devices, "path": path})),
            )
            .await?;
        }
        Ok(())
    }

    pub async fn folder_status(&self, folder_id: &str) -> Result<Value, String> {
        self.json(
            Method::GET,
            &format!("/rest/db/status?folder={}", urlencoding_path(folder_id)),
            None,
        )
        .await
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
pub struct Device {
    #[serde(rename = "deviceID")]
    pub device_id: String,
    pub name: String,
}

fn urlencoding_path(value: &str) -> String {
    value
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

pub fn parse_config(xml: &str) -> Option<SyncthingEndpoint> {
    let gui = regex::Regex::new(r"(?is)<gui\b([^>]*)>(.*?)</gui>").ok()?;
    let captures = gui.captures(xml)?;
    let attrs = &captures[1];
    let enabled = regex::Regex::new(r#"\benabled\s*=\s*["'](true|false)["']"#)
        .ok()?
        .captures(attrs)
        .is_none_or(|capture| capture[1].eq_ignore_ascii_case("true"));
    if !enabled {
        return None;
    }
    let tls = regex::Regex::new(r#"\btls\s*=\s*["'](true|false)["']"#)
        .ok()?
        .captures(attrs)
        .is_some_and(|capture| capture[1].eq_ignore_ascii_case("true"));
    let address_re = regex::Regex::new(r"(?is)<address>\s*([^<]+)\s*</address>").ok()?;
    let address = address_re.captures(&captures[2])?.get(1)?.as_str().trim();
    let key_re = regex::Regex::new(r"(?is)<apikey>\s*([^<]+)\s*</apikey>").ok()?;
    let api_key = key_re.captures(xml)?.get(1)?.as_str().trim();
    if api_key.is_empty() {
        return None;
    }
    let address = if address.starts_with(':') {
        format!("127.0.0.1{address}")
    } else if let Some(port) = address.strip_prefix("0.0.0.0:") {
        format!("127.0.0.1:{port}")
    } else if let Some(port) = address.strip_prefix("[::]:") {
        format!("[::1]:{port}")
    } else {
        address.to_owned()
    };
    Some(SyncthingEndpoint {
        base_url: format!("{}{address}", if tls { "https://" } else { "http://" }),
        api_key: api_key.to_owned(),
    })
}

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
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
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
    fn parses_http_https_and_requires_key() {
        assert_eq!(parse_config("<configuration><gui tls=\"false\"><address>127.0.0.1:8384</address></gui><apikey>secret</apikey></configuration>").unwrap().base_url, "http://127.0.0.1:8384");
        assert_eq!(parse_config("<configuration><gui tls=\"true\"><address>127.0.0.1:8384</address></gui><apikey>x</apikey></configuration>").unwrap().base_url, "https://127.0.0.1:8384");
        assert!(parse_config("<gui><address>:8384</address></gui>").is_none());
        assert!(
            parse_config("<gui enabled=\"false\"><address>127.0.0.1:8384</address></gui><apikey>x</apikey>")
                .is_none()
        );
        assert_eq!(
            parse_config("<gui><address>0.0.0.0:8384</address></gui><apikey>x</apikey>")
                .unwrap()
                .base_url,
            "http://127.0.0.1:8384"
        );
        assert_eq!(
            parse_config("<gui><address>[::]:8384</address></gui><apikey>x</apikey>")
                .unwrap()
                .base_url,
            "http://[::1]:8384"
        );
    }
    #[test]
    fn discovers_xdg_state_config_and_redacts_key() {
        let home = temp();
        let state = home.join("state");
        let config = state.join("syncthing/config.xml");
        fs::create_dir_all(config.parent().unwrap()).unwrap();
        fs::write(
            &config,
            "<gui tls=\"false\"><address>127.0.0.1:8384</address></gui><apikey>secret</apikey>",
        )
        .unwrap();
        let endpoint = SyncthingEndpoint::discover(&home, Some(&state)).unwrap();
        assert_eq!(endpoint.base_url, "http://127.0.0.1:8384");
        assert!(!format!("{endpoint:?}").contains("secret"));
        fs::remove_dir_all(home).unwrap();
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
    #[tokio::test]
    async fn rest_auth_list_and_folder_create_then_exact_patch() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let mut requests = Vec::new();
            let mut folder_reads = 0;
            for _ in 0..7 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut bytes = vec![0; 8192];
                let n = sock.read(&mut bytes).await.unwrap();
                let req = String::from_utf8_lossy(&bytes[..n]).to_string();
                assert!(req.to_ascii_lowercase().contains("x-api-key: secret"));
                let (status, body) = if req.starts_with("GET /rest/system/status") {
                    ("200 OK", r#"{"myID":"self"}"#)
                } else if req.starts_with("GET /rest/config/devices") {
                    (
                        "200 OK",
                        r#"[{"deviceID":"self","name":"me"},{"deviceID":"peer","name":"Peer"}]"#,
                    )
                } else if req.starts_with("GET /rest/config/folders/f") {
                    folder_reads += 1;
                    if folder_reads == 1 {
                        ("404 Not Found", "folder not found")
                    } else {
                        ("200 OK", r#"{"id":"f","path":"/old","devices":[{"deviceID":"old"}]}"#)
                    }
                } else if req.starts_with("GET /rest/config/defaults/folder") {
                    ("200 OK", r#"{"type":"sendreceive","devices":[]}"#)
                } else if req.starts_with("POST /rest/config/folders")
                    || req.starts_with("PATCH /rest/config/folders/f")
                {
                    ("200 OK", "OK")
                } else {
                    panic!("unexpected request: {req}");
                };
                requests.push(req.clone());
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                sock.write_all(response.as_bytes()).await.unwrap();
            }
            requests
        });
        let ep = SyncthingEndpoint {
            base_url: format!("http://{addr}"),
            api_key: "secret".into(),
        };
        let devices = ep.list_devices().await.unwrap();
        assert_eq!(
            devices,
            vec![Device {
                device_id: "peer".into(),
                name: "Peer".into()
            }]
        );
        ep.ensure_folder("f", "F", Path::new("/tmp/f"), &["new".into()])
            .await
            .unwrap();
        ep.ensure_folder("f", "F", Path::new("/tmp/f"), &["new".into()])
            .await
            .unwrap();
        let reqs = server.await.unwrap();
        assert!(
            reqs.iter()
                .any(|r| r.starts_with("POST /rest/config/folders"))
        );
        assert!(
            reqs.iter()
                .any(|r| r.starts_with("PATCH /rest/config/folders/f"))
        );
        let patch = reqs
            .iter()
            .find(|request| request.starts_with("PATCH /rest/config/folders/f"))
            .unwrap();
        assert!(patch.contains(r#""devices":[{"deviceID":"new"}]"#));
        assert!(patch.contains(r#""path":"/tmp/f""#));
    }
}
