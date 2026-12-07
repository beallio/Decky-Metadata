//! R2-compatible S3 client with SigV4 request signing.

use chrono::Utc;
use futures_util::StreamExt;
use reqwest::{Body, Client, Method, Response, StatusCode, Url};
use ring::{digest, hmac};
use serde_json::{Map, Value};
use std::{
    collections::HashSet,
    error::Error as StdError,
    fmt,
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
    sync::atomic::{AtomicU64, Ordering},
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const EMPTY_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const MAX_LIST_PAGES: usize = 1000;
static TEMP_ID: AtomicU64 = AtomicU64::new(0);

#[derive(Clone)]
pub struct R2Config {
    pub account_id: Option<String>,
    pub endpoint: Option<String>,
    pub bucket: String,
    pub access_key_id: String,
    pub secret_access_key: String,
}

impl fmt::Debug for R2Config {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("R2Config")
            .field("account_id", &self.account_id)
            .field("endpoint", &self.endpoint)
            .field("bucket", &self.bucket)
            .field("access_key_id", &self.access_key_id)
            .field("secret_access_key", &"[REDACTED]")
            .finish()
    }
}

impl R2Config {
    pub fn validate(&self) -> Result<(), R2Error> {
        let bucket = self.bucket.as_bytes();
        if !(3..=63).contains(&bucket.len())
            || !bucket
                .iter()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
        {
            return Err(R2Error::config(
                "bucket must be 3-63 lowercase letters, digits, or hyphens",
            ));
        }
        if self.account_id.is_some() == self.endpoint.is_some() {
            return Err(R2Error::config(
                "exactly one of account_id or endpoint is required",
            ));
        }
        if self
            .account_id
            .as_ref()
            .is_some_and(|v| v.is_empty() || !v.bytes().all(|b| b.is_ascii_alphanumeric()))
        {
            return Err(R2Error::config(
                "account_id must contain only ASCII letters and digits",
            ));
        }
        if let Some(endpoint) = &self.endpoint {
            let url = Url::parse(endpoint)
                .map_err(|_| R2Error::config("endpoint must be an absolute HTTP(S) URL"))?;
            if !matches!(url.scheme(), "http" | "https")
                || url.host_str().is_none()
                || url.query().is_some()
                || url.fragment().is_some()
            {
                return Err(R2Error::config(
                    "endpoint must be an absolute HTTP(S) URL without query or fragment",
                ));
            }
        }
        if self.access_key_id.is_empty() || self.secret_access_key.is_empty() {
            return Err(R2Error::config(
                "access key ID and secret access key must not be empty",
            ));
        }
        Ok(())
    }

    pub fn from_json(value: &Value) -> Result<Self, R2Error> {
        let object = value
            .as_object()
            .ok_or_else(|| R2Error::config("configuration must be a JSON object"))?;
        let string = |key: &str| -> Result<Option<String>, R2Error> {
            match object.get(key) {
                None | Some(Value::Null) => Ok(None),
                Some(Value::String(s)) => Ok(Some(s.clone())),
                _ => Err(R2Error::config(format!("{key} must be a string"))),
            }
        };
        let config = Self {
            account_id: string("accountId")?,
            endpoint: string("endpoint")?,
            bucket: string("bucket")?.ok_or_else(|| R2Error::config("bucket is required"))?,
            access_key_id: string("accessKeyId")?
                .ok_or_else(|| R2Error::config("accessKeyId is required"))?,
            secret_access_key: string("secretAccessKey")?
                .ok_or_else(|| R2Error::config("secretAccessKey is required"))?,
        };
        config.validate()?;
        Ok(config)
    }

    pub fn save(&self, path: impl AsRef<Path>) -> Result<(), R2Error> {
        self.validate()?;
        let path = path.as_ref();
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        fs::create_dir_all(parent).map_err(R2Error::io)?;
        let mut value = Map::new();
        if let Some(v) = &self.account_id {
            value.insert("accountId".into(), Value::String(v.clone()));
        }
        if let Some(v) = &self.endpoint {
            value.insert("endpoint".into(), Value::String(v.clone()));
        }
        value.insert("bucket".into(), Value::String(self.bucket.clone()));
        value.insert(
            "accessKeyId".into(),
            Value::String(self.access_key_id.clone()),
        );
        value.insert(
            "secretAccessKey".into(),
            Value::String(self.secret_access_key.clone()),
        );
        let bytes = serde_json::to_vec(&Value::Object(value))
            .map_err(|e| R2Error::config(e.to_string()))?;
        let id = TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let temp = parent.join(format!(".playtime-r2-{}-{id}.tmp", std::process::id()));
        let result = (|| {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(&temp)
                .map_err(R2Error::io)?;
            file.write_all(&bytes).map_err(R2Error::io)?;
            file.sync_all().map_err(R2Error::io)?;
            drop(file);
            fs::rename(&temp, path).map_err(R2Error::io)?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temp);
        }
        result
    }

    pub fn load(path: impl AsRef<Path>) -> Result<Self, R2Error> {
        let bytes = fs::read(path).map_err(R2Error::io)?;
        let value: Value =
            serde_json::from_slice(&bytes).map_err(|e| R2Error::config(e.to_string()))?;
        Self::from_json(&value)
    }
}

#[derive(Debug)]
pub struct R2Error {
    pub status: Option<u16>,
    message: String,
}
impl R2Error {
    fn config(message: impl Into<String>) -> Self {
        Self {
            status: None,
            message: message.into(),
        }
    }
    fn io(error: std::io::Error) -> Self {
        Self::config(error.to_string())
    }
    async fn response(response: Response) -> Self {
        let status = response.status().as_u16();
        let body = response.text().await.unwrap_or_default();
        Self {
            status: Some(status),
            message: if body.is_empty() {
                format!("HTTP {status}")
            } else {
                format!("HTTP {status}: {body}")
            },
        }
    }
}
impl fmt::Display for R2Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}
impl StdError for R2Error {}
impl From<reqwest::Error> for R2Error {
    fn from(e: reqwest::Error) -> Self {
        Self::config(e.to_string())
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ObjectInfo {
    pub key: String,
    pub etag: String,
    pub size: u64,
    pub last_modified: String,
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GetResult {
    NotModified,
    Body {
        bytes: Vec<u8>,
        etag: Option<String>,
    },
}
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileGetResult {
    NotModified,
    Body { etag: Option<String> },
}

#[derive(Clone)]
pub struct R2Client {
    config: R2Config,
    client: Client,
    base: Url,
}
impl R2Client {
    pub fn new(config: R2Config) -> Result<Self, R2Error> {
        config.validate()?;
        let endpoint = config.endpoint.clone().unwrap_or_else(|| {
            format!(
                "https://{}.r2.cloudflarestorage.com",
                config.account_id.as_deref().unwrap()
            )
        });
        let mut base = Url::parse(&endpoint).map_err(|e| R2Error::config(e.to_string()))?;
        let path = format!(
            "{}/{}",
            base.path().trim_end_matches('/'),
            uri_encode(&config.bucket, false)
        );
        base.set_path(&path);
        let client = Client::builder()
            .connect_timeout(std::time::Duration::from_secs(10))
            .timeout(std::time::Duration::from_secs(120))
            .redirect(reqwest::redirect::Policy::none())
            .build()?;
        Ok(Self {
            config,
            client,
            base,
        })
    }

    pub async fn put_object(&self, key: &str, bytes: &[u8]) -> Result<String, R2Error> {
        let response = self.request(Method::PUT, key, &[], &[], bytes).await?;
        let response = ensure_success(response).await?;
        Ok(response
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_owned())
    }
    pub async fn put_object_file(&self, key: &str, path: &Path) -> Result<String, R2Error> {
        let hash_path = path.to_path_buf();
        let (payload_hash, size) = tokio::task::spawn_blocking(move || hash_file(&hash_path))
            .await
            .map_err(|error| R2Error::config(error.to_string()))??;
        let file = tokio::fs::File::open(path).await.map_err(R2Error::io)?;
        let stream = futures_util::stream::try_unfold(file, |mut file| async move {
            let mut chunk = vec![0u8; 64 * 1024];
            let read = file.read(&mut chunk).await?;
            if read == 0 {
                Ok::<_, std::io::Error>(None)
            } else {
                chunk.truncate(read);
                Ok(Some((chunk, file)))
            }
        });
        let response = self
            .request_body(
                Method::PUT,
                key,
                &[],
                &[],
                Body::wrap_stream(stream),
                &payload_hash,
                Some(size),
            )
            .await?;
        let response = ensure_success(response).await?;
        Ok(response
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .to_owned())
    }

    pub async fn get_object_to_file(
        &self,
        key: &str,
        if_none_match: Option<&str>,
        path: &Path,
        max_bytes: u64,
    ) -> Result<FileGetResult, R2Error> {
        let mut headers = Vec::new();
        if let Some(value) = if_none_match {
            headers.push(("if-none-match", value));
        }
        let response = self.request(Method::GET, key, &[], &headers, &[]).await?;
        if response.status() == StatusCode::NOT_MODIFIED {
            return Ok(FileGetResult::NotModified);
        }
        let response = ensure_success(response).await?;
        if response.content_length().is_some_and(|length| length > max_bytes) {
            return Err(R2Error::config("peer snapshot exceeds the download size limit"));
        }
        let etag = response
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        let parent = path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        fs::create_dir_all(parent).map_err(R2Error::io)?;
        let id = TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let temp = parent.join(format!(".playtime-r2-download-{}-{id}.tmp", std::process::id()));
        let output = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&temp)
            .map_err(R2Error::io)?;
        let temp_for_download = temp.clone();
        let path_for_download = path.to_path_buf();
        let result = async move {
            let mut output = tokio::fs::File::from_std(output);
            let mut stream = response.bytes_stream();
            let mut size = 0u64;
            while let Some(chunk) = stream.next().await {
                let chunk = chunk?;
                size = size
                    .checked_add(chunk.len() as u64)
                    .ok_or_else(|| R2Error::config("peer snapshot size overflow"))?;
                if size > max_bytes {
                    return Err(R2Error::config(
                        "peer snapshot exceeds the download size limit",
                    ));
                }
                output.write_all(&chunk).await.map_err(R2Error::io)?;
            }
            output.sync_all().await.map_err(R2Error::io)?;
            drop(output);
            tokio::fs::rename(&temp_for_download, path_for_download)
                .await
                .map_err(R2Error::io)?;
            Ok(FileGetResult::Body { etag })
        }
        .await;
        if result.is_err() {
            let _ = tokio::fs::remove_file(&temp).await;
        }
        result
    }
    pub async fn get_object(
        &self,
        key: &str,
        if_none_match: Option<&str>,
    ) -> Result<GetResult, R2Error> {
        let mut headers = Vec::new();
        if let Some(value) = if_none_match {
            headers.push(("if-none-match", value));
        }
        let response = self.request(Method::GET, key, &[], &headers, &[]).await?;
        if response.status() == StatusCode::NOT_MODIFIED {
            return Ok(GetResult::NotModified);
        }
        let response = ensure_success(response).await?;
        let etag = response
            .headers()
            .get(reqwest::header::ETAG)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned);
        Ok(GetResult::Body {
            bytes: response.bytes().await?.to_vec(),
            etag,
        })
    }
    pub async fn head_object(&self, key: &str) -> Result<ObjectInfo, R2Error> {
        let response =
            ensure_success(self.request(Method::HEAD, key, &[], &[], &[]).await?).await?;
        Ok(ObjectInfo {
            key: key.to_owned(),
            etag: response
                .headers()
                .get(reqwest::header::ETAG)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned(),
            size: response
                .headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok())
                .and_then(|s| s.parse().ok())
                .unwrap_or(0),
            last_modified: response
                .headers()
                .get(reqwest::header::LAST_MODIFIED)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_owned(),
        })
    }
    pub async fn list_objects_v2(&self, prefix: &str) -> Result<Vec<ObjectInfo>, R2Error> {
        let mut all = Vec::new();
        let mut token: Option<String> = None;
        let mut seen = HashSet::new();
        for _ in 0..MAX_LIST_PAGES {
            let mut query = vec![("list-type", "2".to_owned()), ("prefix", prefix.to_owned())];
            if let Some(token) = &token {
                query.push(("continuation-token", token.clone()));
            }
            let query_refs: Vec<_> = query.iter().map(|(a, b)| (*a, b.as_str())).collect();
            let response =
                ensure_success(self.request(Method::GET, "", &query_refs, &[], &[]).await?).await?;
            let xml = response.text().await?;
            let page = parse_list_xml(&xml)?;
            all.extend(page.objects);
            match page.next_token {
                Some(next) if page.truncated => {
                    if !seen.insert(next.clone()) {
                        return Err(R2Error::config(
                            "repeated ListObjectsV2 continuation token",
                        ));
                    }
                    token = Some(next);
                }
                _ => return Ok(all),
            }
        }
        Err(R2Error::config(
            "ListObjectsV2 exceeded the maximum page count",
        ))
    }

    pub async fn test_connection(&self) -> Result<(), R2Error> {
        let query = [("list-type", "2"), ("max-keys", "1")];
        let response =
            ensure_success(self.request(Method::GET, "", &query, &[], &[]).await?).await?;
        parse_list_xml(&response.text().await?)?;
        Ok(())
    }
    pub async fn delete_object(&self, key: &str) -> Result<(), R2Error> {
        ensure_success(self.request(Method::DELETE, key, &[], &[], &[]).await?).await?;
        Ok(())
    }

    async fn request(
        &self,
        method: Method,
        key: &str,
        query: &[(&str, &str)],
        extras: &[(&str, &str)],
        body: &[u8],
    ) -> Result<Response, R2Error> {
        let payload_hash = if body.is_empty() {
            EMPTY_SHA256.to_owned()
        } else {
            sha256(body)
        };
        self.request_body(
            method,
            key,
            query,
            extras,
            Body::from(body.to_vec()),
            &payload_hash,
            None,
        )
        .await
    }

    async fn request_body(
        &self,
        method: Method,
        key: &str,
        query: &[(&str, &str)],
        extras: &[(&str, &str)],
        body: Body,
        payload_hash: &str,
        content_length: Option<u64>,
    ) -> Result<Response, R2Error> {
        let path = if key.is_empty() {
            self.base.path().to_owned()
        } else {
            format!(
                "{}/{}",
                self.base.path().trim_end_matches('/'),
                uri_encode(key, true)
            )
        };
        let query = canonical_query(query);
        let mut url = self.base.clone();
        url.set_path(&path);
        url.set_query(if query.is_empty() { None } else { Some(&query) });
        let authority = url
            .host_str()
            .ok_or_else(|| R2Error::config("endpoint has no host"))?
            .to_owned()
            + &url.port().map(|p| format!(":{p}")).unwrap_or_default();
        let timestamp = Utc::now().format("%Y%m%dT%H%M%SZ").to_string();
        let mut headers = vec![
            ("host".to_owned(), authority),
            ("x-amz-content-sha256".to_owned(), payload_hash.to_owned()),
            ("x-amz-date".to_owned(), timestamp.clone()),
        ];
        headers.extend(
            extras
                .iter()
                .map(|(k, v)| (k.to_ascii_lowercase(), (*v).to_owned())),
        );
        let (_, authorization, _) = sign_v4(
            &self.config.access_key_id,
            &self.config.secret_access_key,
            "auto",
            "s3",
            &timestamp,
            method.as_str(),
            &path,
            &query,
            &headers,
            payload_hash,
        );
        let mut req = self
            .client
            .request(method, url)
            .header("x-amz-date", timestamp)
            .header("x-amz-content-sha256", payload_hash)
            .header("authorization", authorization)
            .body(body);
        if let Some(length) = content_length {
            req = req.header(reqwest::header::CONTENT_LENGTH, length);
        }
        for (name, value) in extras {
            req = req.header(*name, *value);
        }
        Ok(req.send().await?)
    }

}
async fn ensure_success(response: Response) -> Result<Response, R2Error> {
    if response.status().is_success() {
        Ok(response)
    } else {
        Err(R2Error::response(response).await)
    }
}

fn hex(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 15) as usize] as char);
    }
    out
}
fn sha256(bytes: &[u8]) -> String {
    hex(digest::digest(&digest::SHA256, bytes).as_ref())
}
fn hash_file(path: &Path) -> Result<(String, u64), R2Error> {
    let mut file = fs::File::open(path).map_err(R2Error::io)?;
    let mut context = digest::Context::new(&digest::SHA256);
    let mut buffer = [0u8; 64 * 1024];
    let mut size = 0u64;
    loop {
        let read = file.read(&mut buffer).map_err(R2Error::io)?;
        if read == 0 {
            break;
        }
        size = size
            .checked_add(read as u64)
            .ok_or_else(|| R2Error::config("snapshot size overflow"))?;
        context.update(&buffer[..read]);
    }
    Ok((hex(context.finish().as_ref()), size))
}
fn hmac_sha256(key: &[u8], message: &[u8]) -> Vec<u8> {
    hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, key), message)
        .as_ref()
        .to_vec()
}
fn uri_encode(input: &str, keep_slash: bool) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(byte as char)
            }
            b'/' if keep_slash => out.push('/'),
            other => {
                out.push('%');
                out.push_str(&format!("{other:02X}"));
            }
        }
    }
    out
}
fn canonical_query(params: &[(&str, &str)]) -> String {
    let mut values: Vec<_> = params
        .iter()
        .map(|(k, v)| (uri_encode(k, false), uri_encode(v, false)))
        .collect();
    values.sort();
    values
        .into_iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&")
}
fn normalize_header(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}
fn sign_v4(
    access_key: &str,
    secret_key: &str,
    region: &str,
    service: &str,
    timestamp: &str,
    method: &str,
    canonical_uri: &str,
    query: &str,
    headers: &[(String, String)],
    payload_hash: &str,
) -> (String, String, String) {
    let date = &timestamp[..8];
    let mut sorted = headers.to_vec();
    sorted.sort_by(|a, b| a.0.to_ascii_lowercase().cmp(&b.0.to_ascii_lowercase()));
    let canonical_headers: String = sorted
        .iter()
        .map(|(n, v)| format!("{}:{}\n", n.to_ascii_lowercase(), normalize_header(v)))
        .collect();
    let signed_headers = sorted
        .iter()
        .map(|(n, _)| n.to_ascii_lowercase())
        .collect::<Vec<_>>()
        .join(";");
    let request = format!(
        "{method}\n{canonical_uri}\n{query}\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
    );
    let scope = format!("{date}/{region}/{service}/aws4_request");
    let to_sign = format!(
        "AWS4-HMAC-SHA256\n{timestamp}\n{scope}\n{}",
        sha256(request.as_bytes())
    );
    let kd = hmac_sha256(format!("AWS4{secret_key}").as_bytes(), date.as_bytes());
    let kr = hmac_sha256(&kd, region.as_bytes());
    let ks = hmac_sha256(&kr, service.as_bytes());
    let key = hmac_sha256(&ks, b"aws4_request");
    let signature = hex(&hmac_sha256(&key, to_sign.as_bytes()));
    let auth = format!(
        "AWS4-HMAC-SHA256 Credential={access_key}/{scope}, SignedHeaders={signed_headers}, Signature={signature}"
    );
    (signature, auth, request)
}

struct ListPage {
    objects: Vec<ObjectInfo>,
    truncated: bool,
    next_token: Option<String>,
}
fn parse_list_xml(xml: &str) -> Result<ListPage, R2Error> {
    fn values(xml: &str, tag: &str) -> Vec<String> {
        let open = format!("<{tag}>");
        let close = format!("</{tag}>");
        let mut result = Vec::new();
        let mut rest = xml;
        while let Some(start) = rest.find(&open) {
            rest = &rest[start + open.len()..];
            let Some(end) = rest.find(&close) else { break };
            result.push(xml_unescape(&rest[..end]).trim().to_owned());
            rest = &rest[end + close.len()..];
        }
        result
    }
    if !xml.contains("<ListBucketResult") {
        return Err(R2Error::config(
            "malformed ListObjectsV2 XML: missing ListBucketResult",
        ));
    }
    let mut objects = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<Contents>") {
        rest = &rest[start + 10..];
        let Some(end) = rest.find("</Contents>") else {
            return Err(R2Error::config(
                "malformed ListObjectsV2 XML: unterminated Contents",
            ));
        };
        let content = &rest[..end];
        let one = |tag: &str| {
            values(content, tag).into_iter().next().ok_or_else(|| {
                R2Error::config(format!("malformed ListObjectsV2 XML: missing {tag}"))
            })
        };
        let size = one("Size")?
            .parse()
            .map_err(|_| R2Error::config("malformed ListObjectsV2 XML: invalid Size"))?;
        objects.push(ObjectInfo {
            key: one("Key")?,
            etag: one("ETag")?,
            size,
            last_modified: one("LastModified")?,
        });
        rest = &rest[end + 11..];
    }
    let truncated = values(xml, "IsTruncated")
        .first()
        .is_some_and(|v| v.eq_ignore_ascii_case("true"));
    let next_token = values(xml, "NextContinuationToken").into_iter().next();
    if truncated && next_token.as_deref().unwrap_or_default().is_empty() {
        return Err(R2Error::config(
            "truncated ListObjectsV2 response omitted continuation token",
        ));
    }
    Ok(ListPage {
        objects,
        truncated,
        next_token,
    })
}
fn xml_unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i + 1..];
        let Some(end) = rest.find(';') else {
            out.push('&');
            continue;
        };
        let entity = &rest[..end];
        match entity {
            "amp" => out.push('&'),
            "lt" => out.push('<'),
            "gt" => out.push('>'),
            "quot" => out.push('"'),
            "apos" => out.push('\''),
            _ if entity.starts_with("#x") => {
                if let Ok(n) = u32::from_str_radix(&entity[2..], 16) {
                    if let Some(c) = char::from_u32(n) {
                        out.push(c)
                    } else {
                        out.push_str("&");
                        out.push_str(entity);
                        out.push(';');
                    }
                } else {
                    out.push('&');
                    out.push_str(entity);
                    out.push(';');
                }
            }
            _ if entity.starts_with('#') => {
                if let Ok(n) = entity[1..].parse::<u32>() {
                    if let Some(c) = char::from_u32(n) {
                        out.push(c)
                    } else {
                        out.push('&');
                        out.push_str(entity);
                        out.push(';');
                    }
                } else {
                    out.push('&');
                    out.push_str(entity);
                    out.push(';');
                }
            }
            _ => {
                out.push('&');
                out.push_str(entity);
                out.push(';');
            }
        }
        rest = &rest[end + 1..];
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};
    fn config() -> R2Config {
        R2Config {
            account_id: Some("abc123".into()),
            endpoint: None,
            bucket: "playtime-test".into(),
            access_key_id: "access".into(),
            secret_access_key: "top-secret".into(),
        }
    }
    #[test]
    fn aws_sigv4_s3_vector() {
        let headers = vec![
            ("host".into(), "examplebucket.s3.amazonaws.com".into()),
            ("range".into(), "bytes=0-9".into()),
            ("x-amz-content-sha256".into(), EMPTY_SHA256.into()),
            ("x-amz-date".into(), "20130524T000000Z".into()),
        ];
        let (sig, _, _) = sign_v4(
            "AWS-EXAMPLE",
            "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
            "us-east-1",
            "s3",
            "20130524T000000Z",
            "GET",
            "/test.txt",
            "",
            &headers,
            EMPTY_SHA256,
        );
        assert_eq!(
            sig,
            "f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41"
        );
    }
    #[test]
    fn uri_encodes_key_bytes_and_keeps_slashes() {
        assert_eq!(uri_encode("space and/é", true), "space%20and/%C3%A9");
    }
    #[test]
    fn parses_list_objects_and_continuation() {
        let page = parse_list_xml("<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>a&amp;b</NextContinuationToken><Contents><Key>a&amp;b</Key><ETag>&quot;tag&quot;</ETag><Size>42</Size><LastModified>2026-01-02T03:04:05Z</LastModified></Contents></ListBucketResult>").unwrap();
        assert!(page.truncated);
        assert_eq!(page.next_token.as_deref(), Some("a&b"));
        assert_eq!(page.objects[0].key, "a&b");
        assert_eq!(page.objects[0].size, 42);
        let final_page =
            parse_list_xml("<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>")
                .unwrap();
        assert!(!final_page.truncated);
        assert!(parse_list_xml("<html><IsTruncated>false</IsTruncated></html>").is_err());
        let spaced = parse_list_xml(
            "<ListBucketResult><IsTruncated> false </IsTruncated><Contents><Key> peer.db </Key><ETag> \"tag\" </ETag><Size> 42 </Size><LastModified> today </LastModified></Contents></ListBucketResult>",
        )
        .unwrap();
        assert!(!spaced.truncated);
        assert_eq!(spaced.objects[0].key, "peer.db");
        assert_eq!(spaced.objects[0].size, 42);
    }
    #[test]
    fn validates_config_and_redacts_secret() {
        let mut c = config();
        c.validate().unwrap();
        c.bucket = "UPPER".into();
        assert!(c.validate().is_err());
        let mut c = config();
        c.endpoint = Some("https://example.test".into());
        assert!(c.validate().is_err());
        let mut c = config();
        c.account_id = None;
        c.endpoint = Some("https://example.test".into());
        c.validate().unwrap();
        assert!(!format!("{:?}", config()).contains("top-secret"));
        assert_eq!(R2Config::from_json(&serde_json::json!({"accountId":"abc123","bucket":"playtime-test","accessKeyId":"access","secretAccessKey":"top-secret"})).unwrap().bucket,"playtime-test");
    }
    #[test]
    fn saves_with_private_permissions_and_loads() {
        let dir = std::env::temp_dir().join(format!(
            "r2-config-{}-{}",
            std::process::id(),
            TEMP_ID.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("config.json");
        config().save(&path).unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(R2Config::load(&path).unwrap().bucket, "playtime-test");
        fs::remove_dir_all(dir).unwrap();
    }
    #[tokio::test]
    #[ignore = "requires two live, bucket-scoped R2 credentials"]
    async fn live_r2_bucket_scope_and_conditional_get() {
        async fn from_env(prefix: &str, endpoint: &str) -> (R2Client, R2Config) {
            let config = R2Config {
                account_id: None,
                endpoint: Some(endpoint.to_owned()),
                bucket: std::env::var(format!("PLAYTIME_R2_TEST_BUCKET_{prefix}")).unwrap(),
                access_key_id: std::env::var(format!("PLAYTIME_R2_TEST_KEY_{prefix}")).unwrap(),
                secret_access_key: std::env::var(format!("PLAYTIME_R2_TEST_SECRET_{prefix}"))
                    .unwrap(),
            };
            (R2Client::new(config.clone()).unwrap(), config)
        }
        let endpoint = std::env::var("PLAYTIME_R2_TEST_ENDPOINT").unwrap();
        let (a, config_a) = from_env("A", &endpoint).await;
        let (b, config_b) = from_env("B", &endpoint).await;
        let key_a = format!("playtime-integration-{}-a", std::process::id());
        let key_b = format!("playtime-integration-{}-b", std::process::id());
        let mut a_on_b = config_a.clone();
        a_on_b.bucket = config_b.bucket.clone();
        let mut b_on_a = config_b.clone();
        b_on_a.bucket = config_a.bucket.clone();
        let a_cross = R2Client::new(a_on_b).unwrap();
        let b_cross = R2Client::new(b_on_a).unwrap();
        let data = b"r2 integration";
        let etag_a = a.put_object(&key_a, data).await.unwrap();
        assert!(matches!(
            a.get_object(&key_a, None).await.unwrap(),
            GetResult::Body { .. }
        ));
        assert!(matches!(
            a.get_object(&key_a, Some(&etag_a)).await.unwrap(),
            GetResult::NotModified
        ));
        assert!(
            a.list_objects_v2(&key_a)
                .await
                .unwrap()
                .iter()
                .any(|o| o.key == key_a)
        );
        a.delete_object(&key_a).await.unwrap();
        assert_eq!(
            a_cross.list_objects_v2(&key_b).await.unwrap_err().status,
            Some(403)
        );
        assert_eq!(
            a_cross.get_object(&key_b, None).await.unwrap_err().status,
            Some(403)
        );
        assert_eq!(
            a_cross.put_object(&key_b, data).await.unwrap_err().status,
            Some(403)
        );
        let etag_b = b.put_object(&key_b, data).await.unwrap();
        assert!(matches!(
            b.get_object(&key_b, None).await.unwrap(),
            GetResult::Body { .. }
        ));
        assert!(matches!(
            b.get_object(&key_b, Some(&etag_b)).await.unwrap(),
            GetResult::NotModified
        ));
        assert!(
            b.list_objects_v2(&key_b)
                .await
                .unwrap()
                .iter()
                .any(|o| o.key == key_b)
        );
        b.delete_object(&key_b).await.unwrap();
        assert_eq!(
            b_cross.list_objects_v2(&key_a).await.unwrap_err().status,
            Some(403)
        );
        assert_eq!(
            b_cross.get_object(&key_a, None).await.unwrap_err().status,
            Some(403)
        );
        assert_eq!(
            b_cross.put_object(&key_a, data).await.unwrap_err().status,
            Some(403)
        );
    }
}
