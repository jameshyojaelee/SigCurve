pub mod agent_installer;
pub mod integrations;
pub mod svg_firewall;
pub mod vault;
pub mod ws_bridge;

use agent_installer::{
    detect_targets, install_targets_with_options, AgentTarget, AgentTargetStatus, InstallReport,
};
use base64::Engine as _;
use integrations::{
    execute_llm_request, execute_notion_request, IntegrationState, LlmApiRequest, LlmApiResponse,
    NotionApiRequest, NotionApiResponse,
};
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use vault::{VaultFileEntry, WorkspaceVault};
use ws_bridge::{
    allowed_origin_patterns, default_desktop_runtime_path, generate_handoff_token,
    try_default_desktop_runtime_path, HandoffFocusCallback, WsBridgeConfig, WsBridgeHandle,
    WsBridgeStatus, DEFAULT_WS_HOST, DEFAULT_WS_PORT, MAX_WS_CLIENTS,
};

pub const MAX_OPENED_FILE_BYTES: u64 = 256 * 1024 * 1024;
pub const OPENSCIENCEINFRA_UPDATES_URL: &str =
    "https://openscienceinfra.com/api/updates/sigcurve";
pub const GITHUB_LATEST_RELEASE_URL: &str =
    "https://api.github.com/repos/jameshyojaelee/SigCurve/releases/latest";
pub const SIGCURVE_DOWNLOAD_URL: &str = "https://jameshyojaelee.github.io/SigCurve/download/";
pub const SIGCURVE_RELEASES_URL: &str = "https://github.com/jameshyojaelee/SigCurve/releases";
pub const UPDATE_CHECK_TIMEOUT_SECS: u64 = 5;
pub const MAX_RELEASE_RESPONSE_BYTES: usize = 512 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LatestReleaseInfo {
    pub tag_name: String,
    pub version: String,
    pub html_url: String,
    pub download_url: String,
    pub published_at: Option<String>,
    pub notes: String,
}

fn parse_strict_https_url(raw_url: &str, label: &str) -> Result<url::Url, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty()
        || trimmed
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace() || b == b'\\')
    {
        return Err(format!(
            "{label} URL must be non-empty and contain no whitespace, backslashes, or control characters"
        ));
    }

    let parsed =
        url::Url::parse(trimmed).map_err(|e| format!("Invalid {label} URL '{trimmed}': {e}"))?;

    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(format!("{label} URL must not contain embedded credentials"));
    }

    if parsed.scheme() != "https" {
        return Err(format!(
            "Blocked non-HTTPS scheme '{}': {label} requires https:// on port 443",
            parsed.scheme()
        ));
    }

    match parsed.port() {
        None | Some(443) => Ok(parsed),
        Some(port) => Err(format!(
            "{label} port {port} is not permitted (only default port 443 is allowed)"
        )),
    }
}

/// Strictly allowlists ONLY SigCurve's Open Science Infra proxy or GitHub Releases API endpoint on HTTPS port 443.
pub fn validate_github_release_api_url(raw_url: &str) -> Result<url::Url, String> {
    let parsed = parse_strict_https_url(raw_url, "GitHub release API")?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "GitHub release API URL is missing a host".to_string())?
        .to_ascii_lowercase();
    let is_github =
        host == "api.github.com" && parsed.path() == "/repos/jameshyojaelee/SigCurve/releases/latest";
    let is_osi = host == "openscienceinfra.com" && parsed.path() == "/api/updates/sigcurve";
    if !is_github && !is_osi {
        return Err(format!(
            "Endpoint '{host}{}' is not allowed for SigCurve release checks",
            parsed.path()
        ));
    }
    Ok(parsed)
}

pub fn build_osi_update_check_url(current_version: &str) -> String {
    let os = if cfg!(target_os = "macos") {
        "macos"
    } else if cfg!(target_os = "windows") {
        "windows"
    } else {
        "linux"
    };
    let arch = if cfg!(target_arch = "aarch64") {
        "arm64"
    } else if cfg!(target_arch = "x86_64") {
        "x64"
    } else {
        "unknown"
    };
    format!(
        "{OPENSCIENCEINFRA_UPDATES_URL}?v={}&os={os}&arch={arch}",
        current_version.trim()
    )
}

/// Strictly allowlists ONLY SigCurve's GitHub Releases pages or official GitHub Pages download URL.
pub fn validate_sigcurve_release_link(raw_url: &str) -> Result<url::Url, String> {
    let parsed = parse_strict_https_url(raw_url, "SigCurve release link")?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "Release link is missing a host".to_string())?
        .to_ascii_lowercase();
    let path = parsed.path();

    let is_github_releases = host == "github.com"
        && (path == "/jameshyojaelee/SigCurve/releases"
            || path.starts_with("/jameshyojaelee/SigCurve/releases/"));
    let is_download_page = host == "jameshyojaelee.github.io"
        && (path == "/SigCurve/download" || path.starts_with("/SigCurve/download/"));

    if !is_github_releases && !is_download_page {
        return Err(format!(
            "Blocked untrusted release link '{raw_url}': only official SigCurve release and download URLs are allowed"
        ));
    }
    Ok(parsed)
}

/// Validates that a SigCurve release link is safe to open externally and enforces
/// Strict Offline Mode (hard-blocking external browser opens while `strict_offline = true`).
pub fn validate_open_release_url(
    state: &IntegrationState,
    url: &str,
) -> Result<url::Url, String> {
    if state.is_strict_offline() {
        return Err(
            "Strict Offline Mode is active: opening external release links is blocked. Disable Strict Offline Mode in Settings to open GitHub Releases."
                .to_string(),
        );
    }
    validate_sigcurve_release_link(url)
}

/// Normalizes and validates a SemVer release tag (e.g. `v0.2.0`, `0.3.0-rc.1+build.4`).
pub fn normalize_release_version(raw_tag: &str) -> Result<String, String> {
    let trimmed = raw_tag.trim();
    if trimmed.is_empty() {
        return Err("release tag is empty".to_string());
    }
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);

    let (without_build, build_meta) = match stripped.split_once('+') {
        Some((before, build)) => (before, Some(build)),
        None => (stripped, None),
    };
    let (core, prerelease) = match without_build.split_once('-') {
        Some((before, pre)) => (before, Some(pre)),
        None => (without_build, None),
    };

    let core_parts: Vec<&str> = core.split('.').collect();
    if core_parts.len() != 3
        || core_parts
            .iter()
            .any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) || p.parse::<u64>().is_err())
    {
        return Err(format!("invalid semantic version core in tag '{raw_tag}'"));
    }

    let is_valid_ident_list = |s: &str| {
        !s.is_empty()
            && s.split('.').all(|id| {
                !id.is_empty()
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            })
    };

    if let Some(pre) = prerelease {
        if !is_valid_ident_list(pre) {
            return Err(format!(
                "invalid semantic version prerelease in tag '{raw_tag}'"
            ));
        }
    }
    if let Some(build) = build_meta {
        if !is_valid_ident_list(build) {
            return Err(format!(
                "invalid semantic version build metadata in tag '{raw_tag}'"
            ));
        }
    }

    Ok(stripped.to_string())
}

fn truncate_release_notes(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let truncated: String = trimmed.chars().take(max_chars).collect();
    format!("{}…", truncated.trim_end())
}

/// Parses a GitHub `/releases/latest` JSON body into a validated `LatestReleaseInfo`.
/// Untrusted or missing `html_url` values are safely replaced with `SIGCURVE_RELEASES_URL`.
pub fn parse_github_latest_release_json(body: &str) -> Result<LatestReleaseInfo, String> {
    let val: serde_json::Value = serde_json::from_str(body)
        .map_err(|e| format!("Invalid GitHub release JSON response: {e}"))?;
    let obj = val
        .as_object()
        .ok_or_else(|| "Expected JSON object from GitHub releases API".to_string())?;

    let tag_name = obj
        .get("tag_name")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "GitHub release JSON missing 'tag_name'".to_string())?
        .to_string();

    let version = normalize_release_version(&tag_name)?;

    let html_url = obj
        .get("html_url")
        .and_then(|v| v.as_str())
        .and_then(|u| validate_sigcurve_release_link(u).ok())
        .map(|u| u.to_string())
        .unwrap_or_else(|| SIGCURVE_RELEASES_URL.to_string());

    let published_at = obj
        .get("published_at")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);

    let notes = obj
        .get("body")
        .and_then(|v| v.as_str())
        .map(|b| truncate_release_notes(b, 600))
        .unwrap_or_default();

    Ok(LatestReleaseInfo {
        tag_name,
        version,
        html_url,
        download_url: SIGCURVE_DOWNLOAD_URL.to_string(),
        published_at,
        notes,
    })
}

/// Performs a native HTTPS GitHub release check with a strict 5-second timeout and no redirects.
/// Hard-blocked immediately whenever `state.is_strict_offline()` is `true`.
pub async fn fetch_latest_release_checked(
    state: &IntegrationState,
    api_url: &str,
    current_version: &str,
) -> Result<LatestReleaseInfo, String> {
    if state.is_strict_offline() {
        return Err(
            "Strict Offline Mode is active: update checks are blocked. Disable Strict Offline Mode to check GitHub Releases."
                .to_string(),
        );
    }

    let validated_url = validate_github_release_api_url(api_url)?;

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(UPDATE_CHECK_TIMEOUT_SECS))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| format!("Failed to initialize update HTTP client: {e}"))?;

    let user_agent = format!("SigCurve/{current_version}");
    let mut response = client
        .get(validated_url)
        .header(reqwest::header::USER_AGENT, user_agent)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .send()
        .await
        .map_err(|e| {
            if e.is_timeout() {
                "Update check timed out (5 s).".to_string()
            } else {
                format!("Update check request failed: {e}")
            }
        })?;

    let status = response.status();
    if status.as_u16() == 404 {
        return Err("No published GitHub release found yet.".to_string());
    }
    if status.as_u16() == 403 || status.as_u16() == 429 {
        return Err("GitHub API rate limit reached. Try again later.".to_string());
    }
    if !status.is_success() {
        return Err(format!(
            "GitHub release check returned HTTP {}",
            status.as_u16()
        ));
    }

    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("Failed reading GitHub release response: {e}"))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_RELEASE_RESPONSE_BYTES {
            return Err("GitHub release response exceeded size cap".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }

    let body = std::str::from_utf8(&bytes)
        .map_err(|_| "GitHub release response was not valid UTF-8".to_string())?;
    parse_github_latest_release_json(body)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenedFileEntry {
    pub path: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HandoffRuntimeInfo {
    pub running: bool,
    pub ws_url: String,
    pub runtime_file_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopVaultHandoffInput {
    pub to_app: String,
    pub payload_contract: String,
    pub mime_type: String,
    pub label: String,
    pub file_name: String,
    pub bytes_base64: String,
    pub width_mm: Option<f64>,
    pub height_mm: Option<f64>,
    pub palette_id: Option<String>,
    #[serde(default)]
    pub raw_input_sha256s: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopVaultHandoffResult {
    pub handoff_id: String,
    pub envelope_path: String,
    pub payload_path: String,
    pub raw_sha256: String,
}

/// Resolves the Desktop Project Vault root (`~/OSI-Vault`, overridable via `OSI_VAULT_ROOT`),
/// failing closed instead of falling back to shared `/tmp` when `HOME`/`USERPROFILE` is unset.
pub fn try_default_osi_vault_root() -> Result<PathBuf, String> {
    if let Some(override_root) = std::env::var_os("OSI_VAULT_ROOT").filter(|v| !v.is_empty()) {
        return Ok(PathBuf::from(override_root));
    }
    if let Some(home) = std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()))
    {
        Ok(PathBuf::from(home).join("OSI-Vault"))
    } else {
        Err("HOME, USERPROFILE, and OSI_VAULT_ROOT are unset; refusing to fall back to shared /tmp for OSI-Vault".to_string())
    }
}

/// Default Desktop Project Vault root (`~/OSI-Vault`, overridable via `OSI_VAULT_ROOT`).
/// Never defaults to `~/Documents` on desktop to avoid iCloud/OneDrive auto-sync of unpublished data.
pub fn default_osi_vault_root() -> PathBuf {
    try_default_osi_vault_root().unwrap_or_default()
}

fn default_vault_root() -> PathBuf {
    default_osi_vault_root().join("Stats")
}

/// Minimal pure-Rust FIPS 180-4 SHA-256 hex digest (zero external dependencies).
pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    let mut out = String::with_capacity(64);
    for word in h {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{word:08x}");
    }
    out
}

fn format_unix_secs_iso8601(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3_600;
    let min = (rem % 3_600) / 60;
    let sec = rem % 60;
    // Howard Hinnant's civil-from-days algorithm (UTC, zero external deps).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}Z")
}

const MAX_OSI_HANDOFF_V2_PAYLOAD_BYTES: usize = 64 * 1024 * 1024; // 64 MiB IPC payload cap

fn generate_uuid_v4() -> String {
    let mut b = [0u8; 16];
    getrandom::getrandom(&mut b).expect("OS CSPRNG unavailable while generating UUIDv4");
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    )
}

fn generate_uuid_v7() -> String {
    let mut b = [0u8; 16];
    getrandom::getrandom(&mut b).expect("OS CSPRNG unavailable while generating UUIDv7");
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    b[0] = ((now_ms >> 40) & 0xff) as u8;
    b[1] = ((now_ms >> 32) & 0xff) as u8;
    b[2] = ((now_ms >> 24) & 0xff) as u8;
    b[3] = ((now_ms >> 16) & 0xff) as u8;
    b[4] = ((now_ms >> 8) & 0xff) as u8;
    b[5] = (now_ms & 0xff) as u8;
    b[6] = (b[6] & 0x0f) | 0x70;
    b[8] = (b[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    )
}

/// Deterministic RFC 8785 JSON Canonicalization Scheme (JCS) serializer for `serde_json::Value`.
pub fn rfc8785_canonical_json(value: &serde_json::Value) -> Result<String, String> {
    match value {
        serde_json::Value::Null => Ok("null".to_string()),
        serde_json::Value::Bool(b) => Ok(if *b { "true" } else { "false" }.to_string()),
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Ok(i.to_string())
            } else if let Some(u) = n.as_u64() {
                Ok(u.to_string())
            } else if let Some(f) = n.as_f64() {
                if !f.is_finite() {
                    return Err("RFC 8785 JCS forbids non-finite floating-point numbers".to_string());
                }
                if f == 0.0 {
                    return Ok("0".to_string());
                }
                if f.fract() == 0.0 && f.abs() < 9_007_199_254_740_992.0 {
                    return Ok(format!("{:.0}", f));
                }
                serde_json::to_string(&f).map_err(|e| e.to_string())
            } else {
                Err("Unsupported JSON number representation".to_string())
            }
        }
        serde_json::Value::String(s) => serde_json::to_string(s).map_err(|e| e.to_string()),
        serde_json::Value::Array(items) => {
            let mut parts = Vec::with_capacity(items.len());
            for item in items {
                parts.push(rfc8785_canonical_json(item)?);
            }
            Ok(format!("[{}]", parts.join(",")))
        }
        serde_json::Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            let mut parts = Vec::with_capacity(keys.len());
            for k in keys {
                let k_json = serde_json::to_string(k).map_err(|e| e.to_string())?;
                let v_json = rfc8785_canonical_json(&map[k])?;
                parts.push(format!("{k_json}:{v_json}"));
            }
            Ok(format!("{{{}}}", parts.join(",")))
        }
    }
}

fn is_valid_osi_mime_type(mime: &str) -> bool {
    if mime.len() < 3 || mime.len() > 256 {
        return false;
    }
    let is_token_char = |b: u8| -> bool {
        b.is_ascii_alphanumeric()
            || matches!(b, b'!' | b'#' | b'$' | b'&' | b'^' | b'_' | b'.' | b'+' | b'-')
    };
    let mut parts = mime.split(';');
    let Some(base) = parts.next() else {
        return false;
    };
    let Some((ty, sub)) = base.split_once('/') else {
        return false;
    };
    if ty.is_empty()
        || ty.len() > 127
        || sub.is_empty()
        || sub.len() > 127
        || !ty.as_bytes()[0].is_ascii_alphanumeric()
        || !sub.as_bytes()[0].is_ascii_alphanumeric()
        || !ty.bytes().all(is_token_char)
        || !sub.bytes().all(is_token_char)
    {
        return false;
    }
    for param in parts {
        let trimmed_lead = param.trim_start_matches(' ');
        let Some((k, v)) = trimmed_lead.split_once('=') else {
            return false;
        };
        if k.is_empty()
            || v.is_empty()
            || !k
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'.' | b'-'))
            || !v.bytes().all(|b| (0x20..=0x7e).contains(&b) && b != b';')
        {
            return false;
        }
    }
    true
}

fn is_valid_osi_handoff_filename(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name.starts_with('.')
        && !name.ends_with('.')
        && name.trim() == name
        && unicode_normalization::is_nfc(name)
        && !name.contains(['/', '\\', ':'])
        && !name.chars().any(char::is_control)
        && !name.eq_ignore_ascii_case("envelope.json")
        && !name.eq_ignore_ascii_case("handoff.json")
}

fn has_osi_absolute_path_token(value: &serde_json::Value) -> bool {
    match value {
        serde_json::Value::Object(map) => map.values().any(has_osi_absolute_path_token),
        serde_json::Value::Array(items) => items.iter().any(has_osi_absolute_path_token),
        serde_json::Value::String(s) => {
            s.contains('\\')
                || s.split_whitespace().any(|w| {
                    w.starts_with('/')
                        || w.starts_with("~/")
                        || w.get(1..3) == Some(":/")
                        || w.get(..5).is_some_and(|p| p.eq_ignore_ascii_case("file:"))
                })
        }
        _ => false,
    }
}

fn create_private_dir_0700(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true).mode(0o700);
        builder
            .create(path)
            .map_err(|e| format!("Failed to create directory {}: {e}", path.display()))?;
        fs::set_permissions(path, fs::Permissions::from_mode(0o700))
            .map_err(|e| format!("Failed to enforce 0700 on {}: {e}", path.display()))?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(path)
            .map_err(|e| format!("Failed to create directory {}: {e}", path.display()))
    }
}

fn write_private_file_0600(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(path)
        .map_err(|e| format!("Failed to create {}: {e}", path.display()))?;
    file.write_all(bytes)
        .and_then(|_| file.flush())
        .and_then(|_| file.sync_all())
        .map_err(|e| format!("Failed writing {}: {e}", path.display()))?;
    drop(file);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))
            .map_err(|e| format!("Failed enforcing 0600 permissions on {}: {e}", path.display()))?;
    }
    Ok(())
}

/// Atomically writes an `osi-handoff-v2` envelope & payload bytes into
/// `<osi_vault_root>/Handoff/<handoff_id>/{envelope.json, payload/<fileName>, receipts/}`.
/// Never embeds absolute filesystem paths inside `envelope.json`.
pub fn write_osi_handoff_v2_to_dir(
    osi_vault_root: &Path,
    input: &DesktopVaultHandoffInput,
) -> Result<DesktopVaultHandoffResult, String> {
    if osi_vault_root.as_os_str().is_empty() {
        return Err("OSI Vault root is empty".to_string());
    }
    if let Ok(root_meta) = fs::symlink_metadata(osi_vault_root) {
        if root_meta.file_type().is_symlink() {
            return Err(format!(
                "Refusing to write handoff into symlinked OSI-Vault root '{}'",
                osi_vault_root.display()
            ));
        }
        if !root_meta.file_type().is_dir() {
            return Err(format!(
                "OSI-Vault root '{}' is not a directory",
                osi_vault_root.display()
            ));
        }
    }

    let to_app = input.to_app.trim().to_ascii_lowercase();
    if to_app.is_empty()
        || to_app.len() > 64
        || to_app.starts_with('-')
        || !to_app
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(format!("Invalid target app slug '{to_app}'"));
    }

    let valid_contract = matches!(
        input.payload_contract.as_str(),
        "osi.panel.svg/1"
            | "osi.panel.svg-raster/1"
            | "osi.panel.png/1"
            | "osi.table/1"
            | "osi.plate/1"
            | "osi.roi/1"
            | "osi.design/1"
    );
    if !valid_contract {
        return Err(format!(
            "Unsupported OSI handoff v2 payload contract '{}'",
            input.payload_contract
        ));
    }

    let clean_name = input.file_name.as_str();
    if !is_valid_osi_handoff_filename(clean_name) {
        return Err(format!(
            "Invalid handoff fileName '{clean_name}' (must be NFC-normalized with no leading/trailing dot or space, control chars, or path separators)"
        ));
    }

    if !is_valid_osi_mime_type(&input.mime_type) {
        return Err(format!("Invalid handoff mimeType '{}'", input.mime_type));
    }

    if !unicode_normalization::is_nfc(&input.label)
        || input.label.chars().any(char::is_control)
        || input.label.encode_utf16().count() > 512
        || input.label.trim() != input.label
    {
        return Err(
            "Invalid handoff label (must be NFC-normalized, <= 512 chars, with no C0/C1 control chars or leading/trailing whitespace)"
                .to_string(),
        );
    }

    let is_svg_contract = input.payload_contract.starts_with("osi.panel.svg");
    let base_mime = input
        .mime_type
        .split(';')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if is_svg_contract != (base_mime == "image/svg+xml")
        || is_svg_contract != clean_name.to_ascii_lowercase().ends_with(".svg")
    {
        return Err(
            "SVG payloadContract, image/svg+xml mimeType, and .svg fileName must be consistent"
                .to_string(),
        );
    }

    let trimmed_b64 = input.bytes_base64.trim();
    let max_b64_len = MAX_OSI_HANDOFF_V2_PAYLOAD_BYTES.div_ceil(3) * 4;
    if trimmed_b64.len() > max_b64_len {
        return Err(format!(
            "Handoff base64 payload exceeds {MAX_OSI_HANDOFF_V2_PAYLOAD_BYTES} byte decoded cap"
        ));
    }

    let bytes = base64::engine::general_purpose::STANDARD
        .decode(trimmed_b64)
        .map_err(|e| format!("Invalid base64 payload: {e}"))?;
    if bytes.len() > MAX_OSI_HANDOFF_V2_PAYLOAD_BYTES {
        return Err(format!(
            "Handoff payload ({} bytes) exceeds {MAX_OSI_HANDOFF_V2_PAYLOAD_BYTES} byte cap",
            bytes.len()
        ));
    }
    let raw_sha256 = sha256_hex(&bytes);
    let clean_sha256 = if is_svg_contract {
        Some(
            svg_firewall::checked_svg_for_contract(&bytes, &input.payload_contract)?
                .clean_sha256,
        )
    } else {
        None
    };

    let handoff_id = generate_uuid_v4();
    let artifact_id = generate_uuid_v7();

    let handoff_root = osi_vault_root.join("Handoff");
    if let Ok(hmeta) = fs::symlink_metadata(&handoff_root) {
        if hmeta.file_type().is_symlink() {
            return Err(format!(
                "Refusing to write handoff into symlinked Handoff directory '{}'",
                handoff_root.display()
            ));
        }
        if !hmeta.file_type().is_dir() {
            return Err(format!(
                "Handoff path '{}' is not a directory",
                handoff_root.display()
            ));
        }
    } else {
        create_private_dir_0700(&handoff_root)?;
    }

    let stage_dir = handoff_root.join(format!(".partial-{handoff_id}"));
    let final_dir = handoff_root.join(&handoff_id);
    let stage_payload_dir = stage_dir.join("payload");
    let stage_receipts_dir = stage_dir.join("receipts");
    create_private_dir_0700(&stage_dir)?;
    if let Err(e) = create_private_dir_0700(&stage_payload_dir)
        .and_then(|_| create_private_dir_0700(&stage_receipts_dir))
    {
        let _ = fs::remove_dir_all(&stage_dir);
        return Err(e);
    }

    let stage_payload_file = stage_payload_dir.join(clean_name);
    if let Err(e) = write_private_file_0600(&stage_payload_file, &bytes) {
        let _ = fs::remove_dir_all(&stage_dir);
        return Err(format!("Failed to write handoff payload bytes: {e}"));
    }

    let created_at_iso = {
        let secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        format_unix_secs_iso8601(secs)
    };

    let palette_id = match input.palette_id.as_deref() {
        None => "okabe-ito".to_string(),
        Some(raw) => {
            if !unicode_normalization::is_nfc(raw)
                || raw.chars().any(char::is_control)
                || raw.trim() != raw
            {
                let _ = fs::remove_dir_all(&stage_dir);
                return Err(
                    "Invalid paletteId (must be NFC-normalized with no C0/C1 control chars or leading/trailing whitespace)"
                        .to_string(),
                );
            }
            let normalized = raw.replace('_', "-");
            if normalized.is_empty()
                || normalized.len() > 64
                || normalized.starts_with('-')
                || !normalized
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            {
                let _ = fs::remove_dir_all(&stage_dir);
                return Err(format!(
                    "Invalid paletteId '{raw}' (must be 1..=64 ASCII alphanumeric/hyphen chars)"
                ));
            }
            normalized
        }
    };

    if let Some(w) = input.width_mm {
        if !w.is_finite() || w <= 0.0 {
            let _ = fs::remove_dir_all(&stage_dir);
            return Err(format!(
                "Invalid widthMm ({w}): must be a finite positive number"
            ));
        }
    }
    if let Some(h) = input.height_mm {
        if !h.is_finite() || h <= 0.0 {
            let _ = fs::remove_dir_all(&stage_dir);
            return Err(format!(
                "Invalid heightMm ({h}): must be a finite positive number"
            ));
        }
    }

    let mut env_map = serde_json::Map::new();
    env_map.insert(
        "schemaVersion".to_string(),
        serde_json::Value::String("osi-handoff-v2".to_string()),
    );
    env_map.insert(
        "handoffId".to_string(),
        serde_json::Value::String(handoff_id.clone()),
    );
    env_map.insert(
        "fromApp".to_string(),
        serde_json::Value::String("sigcurve".to_string()),
    );
    env_map.insert("toApp".to_string(), serde_json::Value::String(to_app));
    env_map.insert(
        "payloadContract".to_string(),
        serde_json::Value::String(input.payload_contract.clone()),
    );
    env_map.insert(
        "mimeType".to_string(),
        serde_json::Value::String(input.mime_type.clone()),
    );
    env_map.insert(
        "label".to_string(),
        serde_json::Value::String(input.label.clone()),
    );
    env_map.insert(
        "artifactId".to_string(),
        serde_json::Value::String(artifact_id),
    );
    env_map.insert(
        "fileName".to_string(),
        serde_json::Value::String(clean_name.to_string()),
    );
    env_map.insert(
        "sizeBytes".to_string(),
        serde_json::Value::Number(serde_json::Number::from(bytes.len())),
    );
    env_map.insert(
        "rawSha256".to_string(),
        serde_json::Value::String(raw_sha256.clone()),
    );
    if let Some(clean_sha) = clean_sha256 {
        env_map.insert(
            "cleanSha256".to_string(),
            serde_json::Value::String(clean_sha),
        );
    }
    env_map.insert(
        "styleContract".to_string(),
        serde_json::json!({
            "paletteId": palette_id,
            "fontFloorPt": 7
        }),
    );
    let mut validated_raw_inputs: Vec<String> = Vec::new();
    for raw_digest in &input.raw_input_sha256s {
        let clean = raw_digest.trim().to_ascii_lowercase();
        if clean.len() != 64 || !clean.bytes().all(|b| b.is_ascii_hexdigit()) {
            let _ = fs::remove_dir_all(&stage_dir);
            return Err(format!(
                "Invalid rawInputSha256s entry '{raw_digest}' (expected 64-char hex SHA-256)"
            ));
        }
        if !validated_raw_inputs.contains(&clean) {
            validated_raw_inputs.push(clean);
        }
    }
    env_map.insert(
        "provenance".to_string(),
        serde_json::json!({
            "sourceSha256": raw_sha256,
            "rawInputSha256s": validated_raw_inputs
        }),
    );
    env_map.insert(
        "createdAtIso".to_string(),
        serde_json::Value::String(created_at_iso),
    );

    let env_val = serde_json::Value::Object(env_map);
    if has_osi_absolute_path_token(&env_val) {
        let _ = fs::remove_dir_all(&stage_dir);
        return Err("Handoff envelope must not contain absolute or home-relative host paths".to_string());
    }

    let stage_env_file = stage_dir.join("envelope.json");
    let canonical_env = match rfc8785_canonical_json(&env_val) {
        Ok(s) => s,
        Err(e) => {
            let _ = fs::remove_dir_all(&stage_dir);
            return Err(format!("Failed to canonicalize handoff envelope: {e}"));
        }
    };
    if let Err(e) = write_private_file_0600(&stage_env_file, canonical_env.as_bytes()) {
        let _ = fs::remove_dir_all(&stage_dir);
        return Err(format!("Failed to write handoff envelope.json: {e}"));
    }

    if input.width_mm.is_some() || input.height_mm.is_some() {
        let mut bridge_meta = serde_json::Map::new();
        if let Some(w) = input.width_mm {
            bridge_meta.insert("widthMm".to_string(), serde_json::json!(w));
        }
        if let Some(h) = input.height_mm {
            bridge_meta.insert("heightMm".to_string(), serde_json::json!(h));
        }
        let bridge_meta_val = serde_json::Value::Object(bridge_meta);
        if let Ok(meta_json) = rfc8785_canonical_json(&bridge_meta_val) {
            // Loop 14 P2-1: Store bridge-meta.json inside `receipts/` so the bundle root strictly
            // contains ONLY the 3 OSI handoff v2 entries (`envelope.json`, `payload`, `receipts`).
            if let Err(e) = write_private_file_0600(
                &stage_dir.join("receipts").join("bridge-meta.json"),
                meta_json.as_bytes(),
            ) {
                let _ = fs::remove_dir_all(&stage_dir);
                return Err(format!("Failed to write handoff receipts/bridge-meta.json: {e}"));
            }
        }
    }

    if let Err(e) = fs::rename(&stage_dir, &final_dir) {
        let _ = fs::remove_dir_all(&stage_dir);
        return Err(format!("Failed to finalize handoff directory: {e}"));
    }

    Ok(DesktopVaultHandoffResult {
        handoff_id,
        envelope_path: final_dir.join("envelope.json").display().to_string(),
        payload_path: final_dir
            .join("payload")
            .join(clean_name)
            .display()
            .to_string(),
        raw_sha256,
    })
}

/// Strips Windows verbatim path prefixes (`\\?\`, `\\?\UNC\`, `//?/`, `//?/UNC/`) so
/// canonicalized Windows paths compare cleanly against policy rules.
pub(crate) fn strip_windows_verbatim_prefix(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed
        .strip_prefix(r"\\?\UNC\")
        .or_else(|| trimmed.strip_prefix(r"\\?\unc\"))
        .or_else(|| trimmed.strip_prefix("//?/UNC/"))
        .or_else(|| trimmed.strip_prefix("//?/unc/"))
    {
        return format!("//{rest}");
    }
    if let Some(rest) = trimmed
        .strip_prefix(r"\\?\")
        .or_else(|| trimmed.strip_prefix("//?/"))
    {
        return rest.to_string();
    }
    trimmed.to_string()
}

fn normalize_policy_path(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return None;
    }
    let unprefixed = strip_windows_verbatim_prefix(trimmed);
    let normalized = unprefixed.replace('\\', "/");
    let stripped = normalized.trim_end_matches('/');
    if stripped.is_empty() {
        return None;
    }
    Some(stripped.to_ascii_lowercase())
}

fn candidate_home_roots_lower() -> Vec<String> {
    let mut roots = Vec::new();
    for var in ["HOME", "USERPROFILE"] {
        if let Some(val) = std::env::var_os(var) {
            let p = PathBuf::from(&val);
            if let Some(norm) = normalize_policy_path(&p.to_string_lossy()) {
                if !roots.contains(&norm) {
                    roots.push(norm);
                }
            }
            if let Ok(canon) = fs::canonicalize(&p) {
                if let Some(norm) = normalize_policy_path(&canon.to_string_lossy()) {
                    if !roots.contains(&norm) {
                        roots.push(norm);
                    }
                }
            }
        }
    }
    roots
}

const SIGCURVE_APP_IDENTIFIER: &str = "org.sigcurve.desktop";

fn has_parent_traversal_segment(normalized_lower: &str) -> bool {
    normalized_lower.split('/').any(|seg| seg == "..")
}

fn matches_path_or_descendant(lower: &str, base: &str) -> bool {
    lower == base || lower.starts_with(&format!("{base}/"))
}

/// Checks whether a normalized lowercase path sits inside SigCurve's own canonical
/// `app_data_dir().join("vault")` under `home_prefix` (macOS `Library/Application Support/org.sigcurve.desktop/vault`
/// or Windows `AppData/Roaming/org.sigcurve.desktop/vault` & `AppData/Local/org.sigcurve.desktop/vault`).
fn is_allowed_sigcurve_app_data_vault_under_home(lower: &str, home_prefix: &str) -> bool {
    if has_parent_traversal_segment(lower) {
        return false;
    }
    let macos_vault =
        format!("{home_prefix}/library/application support/{SIGCURVE_APP_IDENTIFIER}/vault");
    let win_roaming_vault =
        format!("{home_prefix}/appdata/roaming/{SIGCURVE_APP_IDENTIFIER}/vault");
    let win_local_vault =
        format!("{home_prefix}/appdata/local/{SIGCURVE_APP_IDENTIFIER}/vault");

    matches_path_or_descendant(lower, &macos_vault)
        || matches_path_or_descendant(lower, &win_roaming_vault)
        || matches_path_or_descendant(lower, &win_local_vault)
}

/// Extracts a standard OS user-home prefix (`/users/<user>` on macOS or `<drive>:/users/<user>` on Windows)
/// when `lower` references a subdirectory beneath it, so cross-platform policy checks still catch
/// sensitive `Library/` and `AppData/` paths for any user profile.
fn extract_os_user_home_prefix(lower: &str) -> Option<&str> {
    if let Some(rest) = lower.strip_prefix("/users/") {
        let slash = rest.find('/')?;
        let user = &rest[..slash];
        if !user.is_empty() && user != "." && user != ".." {
            return Some(&lower[.."/users/".len() + slash]);
        }
    }
    if lower.len() >= 10
        && lower.as_bytes()[0].is_ascii_alphabetic()
        && lower.as_bytes()[1] == b':'
        && lower[2..].starts_with("/users/")
    {
        let prefix_len = 2 + "/users/".len();
        let rest = &lower[prefix_len..];
        let slash = rest.find('/')?;
        let user = &rest[..slash];
        if !user.is_empty() && user != "." && user != ".." {
            return Some(&lower[..prefix_len + slash]);
        }
    }
    None
}

fn is_forbidden_system_or_dotfile_root_lower(lower: &str, home_roots: &[String]) -> bool {
    // Windows bare drive roots like "C:" / "C:/" / "C:\" / "\\?\C:\"
    if lower.len() == 2
        && lower.as_bytes()[0].is_ascii_alphabetic()
        && lower.as_bytes()[1] == b':'
    {
        return true;
    }

    const FORBIDDEN_EXACT_ROOTS: &[&str] = &[
        "~",
        "/users",
        "/home",
        "/tmp",
        "/private/tmp",
        "/var",
        "/private/var",
        "/private",
        "/opt",
    ];
    if FORBIDDEN_EXACT_ROOTS.contains(&lower) {
        return true;
    }

    const FORBIDDEN_DOTFILE_SUBDIRS: &[&str] = &[
        ".ssh", ".gnupg", ".aws", ".config", ".kube", ".docker", ".claude", ".cursor", ".codex",
        ".gemini",
    ];
    for sub in FORBIDDEN_DOTFILE_SUBDIRS {
        let tilde_prefix = format!("~/{sub}");
        if matches_path_or_descendant(lower, &tilde_prefix) {
            return true;
        }
    }
    for home in home_roots {
        if lower == home {
            return true;
        }
        for sub in FORBIDDEN_DOTFILE_SUBDIRS {
            let sensitive = format!("{home}/{sub}");
            if matches_path_or_descendant(lower, &sensitive) {
                return true;
            }
        }
    }

    const FORBIDDEN_UNIX_PREFIXES: &[&str] = &[
        "/system",
        "/etc",
        "/private/etc",
        "/usr",
        "/bin",
        "/sbin",
        "/lib",
        "/lib64",
        "/boot",
        "/dev",
        "/proc",
        "/run",
        "/srv",
        "/snap",
        "/sys",
        "/root",
        "/library",
        "/applications",
        "/windows",
        "/var/log",
        "/var/db",
        "/var/run",
        "/var/root",
        "/var/spool",
        "/var/lib",
        "/var/mail",
        "/var/backups",
        "/private/var/log",
        "/private/var/db",
        "/private/var/run",
        "/private/var/root",
        "/private/var/spool",
        "/private/var/lib",
        "/private/var/mail",
        "/private/var/backups",
    ];
    for prefix in FORBIDDEN_UNIX_PREFIXES {
        if matches_path_or_descendant(lower, prefix) {
            return true;
        }
    }

    if lower.len() >= 3
        && lower.as_bytes()[0].is_ascii_alphabetic()
        && lower.as_bytes()[1] == b':'
        && lower.as_bytes()[2] == b'/'
    {
        let drive_rel = &lower[2..];
        if drive_rel == "/users" {
            return true;
        }
        const FORBIDDEN_WIN_PREFIXES: &[&str] = &[
            "/windows",
            "/program files",
            "/program files (x86)",
            "/programdata",
            "/system volume information",
        ];
        for prefix in FORBIDDEN_WIN_PREFIXES {
            if matches_path_or_descendant(drive_rel, prefix) {
                return true;
            }
        }
    }

    false
}

/// Checks whether a normalized path string refers to filesystem root, `$HOME`, broad shared roots
/// (`/Users`, `/tmp`, `/var`), sensitive dotfiles (`~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config`),
/// other applications' `Library/`/`AppData/` directories, or a protected OS directory.
///
/// Permits SigCurve's own canonical `app_data_dir().join("vault")` (both the registered runtime
/// `allowed_app_vault` and canonical macOS `Library/Application Support/org.sigcurve.desktop/vault`
/// / Windows `AppData/{Roaming,Local}/org.sigcurve.desktop/vault` paths).
fn is_forbidden_vault_root_str_with_allowed(raw: &str, allowed_app_vault: Option<&Path>) -> bool {
    let lower = match normalize_policy_path(raw) {
        Some(s) => s,
        // Empty, NUL, or bare Unix root "/"
        None => return true,
    };

    let home_roots = candidate_home_roots_lower();
    if is_forbidden_system_or_dotfile_root_lower(&lower, &home_roots) {
        return true;
    }

    // Explicitly pinned runtime `app_data_dir().join("vault")` (and descendants) is permitted
    // as long as the path contains no `..` traversal segments.
    if !has_parent_traversal_segment(&lower) {
        if let Some(av) = allowed_app_vault {
            if let Some(av_lower) = normalize_policy_path(&av.to_string_lossy()) {
                if matches_path_or_descendant(&lower, &av_lower) {
                    return false;
                }
            }
        }
    }

    const FORBIDDEN_APP_DATA_SUBDIRS: &[&str] = &["library", "appdata"];

    if !is_allowed_sigcurve_app_data_vault_under_home(&lower, "~") {
        for sub in FORBIDDEN_APP_DATA_SUBDIRS {
            let tilde_prefix = format!("~/{sub}");
            if matches_path_or_descendant(&lower, &tilde_prefix) {
                return true;
            }
        }
    }

    let mut all_homes = home_roots;
    if let Some(os_home) = extract_os_user_home_prefix(&lower) {
        if !all_homes.iter().any(|h| h == os_home) {
            all_homes.push(os_home.to_string());
        }
    }

    for home in &all_homes {
        if is_allowed_sigcurve_app_data_vault_under_home(&lower, home) {
            continue;
        }
        for sub in FORBIDDEN_APP_DATA_SUBDIRS {
            let sensitive = format!("{home}/{sub}");
            if matches_path_or_descendant(&lower, &sensitive) {
                return true;
            }
        }
    }

    false
}

#[cfg(test)]
fn is_forbidden_vault_root_str(raw: &str) -> bool {
    is_forbidden_vault_root_str_with_allowed(raw, None)
}

/// Validates that a candidate vault root is an existing canonical directory and is NOT `/` or a
/// protected OS/system directory.
pub fn validate_vault_root(path: impl AsRef<Path>) -> Result<PathBuf, String> {
    validate_vault_root_with_allowed(path, None)
}

fn validate_vault_root_with_allowed(
    path: impl AsRef<Path>,
    allowed_app_vault: Option<&Path>,
) -> Result<PathBuf, String> {
    let raw = path.as_ref();
    let raw_str = raw.to_string_lossy();
    if is_forbidden_vault_root_str_with_allowed(&raw_str, allowed_app_vault) {
        return Err(format!(
            "refusing unsafe or system directory as vault root: {raw_str}"
        ));
    }

    if !raw.exists() {
        return Err(format!("vault root does not exist: {}", raw.display()));
    }

    let canon = fs::canonicalize(raw)
        .map_err(|e| format!("failed to canonicalize vault root {}: {e}", raw.display()))?;

    if !canon.is_dir() {
        return Err(format!(
            "vault root is not a directory: {}",
            canon.display()
        ));
    }

    if canon.parent().is_none()
        || is_forbidden_vault_root_str_with_allowed(&canon.to_string_lossy(), allowed_app_vault)
    {
        return Err(format!(
            "refusing unsafe or system directory as vault root: {}",
            canon.display()
        ));
    }

    Ok(canon)
}

/// Checks whether a file has a supported SigCurve extension for OS file-open allowlisting.
pub fn is_supported_sigcurve_file(path: &Path) -> bool {
    let name = match path.file_name().and_then(|s| s.to_str()) {
        Some(n) => n.to_ascii_lowercase(),
        None => return false,
    };
    name.ends_with(".sigcurve.json")
        || name.ends_with(".sigcurve-handoff.json")
        || name.ends_with(".osi-handoff.json")
        || name.ends_with(".osi-table.json")
        || name.ends_with(".table.json")
        || name.ends_with(".sigcurve")
        || name.ends_with(".pzfx")
        || name.ends_with(".prism")
        || name.ends_with(".csv")
        || name.ends_with(".tsv")
        || name.ends_with(".xlsx")
        || name.ends_with(".txt")
        || name.ends_with(".xml")
}

static EXPORT_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// Sanitizes a suggested filename for native OS Save-As dialogs by stripping path separators,
/// NUL bytes, and control characters.
pub fn sanitize_suggested_filename(raw: &str) -> String {
    let base = raw
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .chars()
        .filter(|c| !c.is_control() && *c != '\0' && *c != ':' && *c != '*' && *c != '?' && *c != '"' && *c != '<' && *c != '>' && *c != '|')
        .collect::<String>();
    let trimmed = base.trim().trim_start_matches('.');
    if trimmed.is_empty() {
        "sigcurve-export".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Atomically writes exported bytes to a user-chosen destination path, refusing paths containing
/// NUL bytes, symlink targets (live or dangling), and directories.
pub fn write_export_file_safe(target: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    let raw_str = target.to_string_lossy();
    if raw_str.is_empty() || raw_str.contains('\0') {
        return Err("refusing export path that is empty or contains NUL bytes".to_string());
    }
    if (bytes.len() as u64) > MAX_OPENED_FILE_BYTES {
        return Err(format!(
            "export payload exceeds maximum allowed size of {MAX_OPENED_FILE_BYTES} bytes"
        ));
    }

    match fs::symlink_metadata(target) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(format!(
                    "refusing to write export to symlink target: {}",
                    target.display()
                ));
            }
            if !meta.file_type().is_file() {
                return Err(format!(
                    "refusing to write export to non-regular file: {}",
                    target.display()
                ));
            }
        }
        Err(e) if e.kind() == ErrorKind::NotFound => {}
        Err(e) => {
            return Err(format!(
                "failed to inspect export destination {}: {e}",
                target.display()
            ))
        }
    }

    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| format!("export path has no parent directory: {}", target.display()))?;
    if !parent.exists() {
        return Err(format!(
            "export destination folder does not exist: {}",
            parent.display()
        ));
    }
    if matches!(fs::symlink_metadata(parent), Ok(m) if !m.file_type().is_dir() && !m.file_type().is_symlink()) {
        return Err(format!(
            "export parent is not a directory: {}",
            parent.display()
        ));
    }

    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("export");
    let pid = std::process::id();

    let (tmp_path, mut tmp_file) = loop {
        let seq = EXPORT_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(".{file_name}.{pid}.{seq}.tmp"));
        match fs::symlink_metadata(&candidate) {
            Ok(_) => continue,
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(format!("failed to stage export file: {e}")),
        }
        match OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(f) => break (candidate, f),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("failed to create staging export file: {e}")),
        }
    };

    let write_res = (|| -> Result<(), std::io::Error> {
        tmp_file.write_all(bytes)?;
        tmp_file.flush()?;
        tmp_file.sync_all()?;
        Ok(())
    })();
    drop(tmp_file);

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed writing export file: {err}"));
    }

    // Re-check target is not a symlink right before rename.
    if let Ok(meta) = fs::symlink_metadata(target) {
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!(
                "refusing to replace symlink or non-regular file: {}",
                target.display()
            ));
        }
    }

    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed to finalize export file: {err}"));
    }

    Ok(fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf()))
}

fn export_dialog_filters(filename: &str, mime_type: &str) -> Vec<(&'static str, Vec<&'static str>)> {
    let lower = filename.to_ascii_lowercase();
    let mime = mime_type.to_ascii_lowercase();
    if lower.ends_with(".svg") || mime.contains("svg") {
        vec![("SVG Vector Image", vec!["svg"])]
    } else if lower.ends_with(".pdf") || mime.contains("pdf") {
        vec![("PDF Document", vec!["pdf"])]
    } else if lower.ends_with(".eps") || mime.contains("postscript") {
        vec![("EPS Vector Image", vec!["eps"])]
    } else if lower.ends_with(".png") || mime.contains("png") {
        vec![("PNG Image", vec!["png"])]
    } else if lower.ends_with(".tif") || lower.ends_with(".tiff") || mime.contains("tiff") {
        vec![("TIFF Image", vec!["tiff", "tif"])]
    } else if lower.ends_with(".sigcurve.json") || lower.ends_with(".sigcurve") {
        vec![("SigCurve Workspace", vec!["sigcurve.json", "sigcurve", "json"])]
    } else if lower.ends_with(".pzfx") {
        vec![("GraphPad Prism XML", vec!["pzfx"])]
    } else if lower.ends_with(".prism") {
        vec![("GraphPad Prism Archive", vec!["prism"])]
    } else if lower.ends_with(".xlsx") || mime.contains("spreadsheetml") {
        vec![("Excel Workbook", vec!["xlsx"])]
    } else if lower.ends_with(".csv") || mime.contains("text/csv") {
        vec![("CSV Table", vec!["csv"])]
    } else if lower.ends_with(".tsv") || mime.contains("tab-separated") {
        vec![("TSV Table", vec!["tsv"])]
    } else if lower.ends_with(".eln") {
        vec![("RO-Crate ELN Archive", vec!["eln"])]
    } else if lower.ends_with(".zip") || mime.contains("zip") {
        vec![("ZIP Archive", vec!["zip"])]
    } else if lower.ends_with(".md") || mime.contains("markdown") {
        vec![("Markdown Document", vec!["md"])]
    } else if lower.ends_with(".tex") {
        vec![("LaTeX Source", vec!["tex"])]
    } else if lower.ends_with(".ipynb") {
        vec![("Jupyter Notebook", vec!["ipynb"])]
    } else if lower.ends_with(".qmd") {
        vec![("Quarto Document", vec!["qmd"])]
    } else if lower.ends_with(".json") || mime.contains("json") {
        vec![("JSON File", vec!["json"])]
    } else {
        vec![]
    }
}

pub struct DesktopState {
    ws_bridge: Mutex<Option<WsBridgeHandle>>,
    vault_root: Mutex<PathBuf>,
    allowed_app_data_vault: Mutex<Option<PathBuf>>,
    opened_files: Mutex<Vec<PathBuf>>,
    last_export_dir: Mutex<Option<PathBuf>>,
}

impl Default for DesktopState {
    fn default() -> Self {
        Self {
            ws_bridge: Mutex::new(None),
            vault_root: Mutex::new(default_vault_root()),
            allowed_app_data_vault: Mutex::new(None),
            opened_files: Mutex::new(Vec::new()),
            last_export_dir: Mutex::new(None),
        }
    }
}

impl DesktopState {
    pub fn with_vault_root(root: PathBuf) -> Result<Self, String> {
        let valid = validate_vault_root(&root)?;
        Ok(Self {
            ws_bridge: Mutex::new(None),
            vault_root: Mutex::new(valid),
            allowed_app_data_vault: Mutex::new(None),
            opened_files: Mutex::new(Vec::new()),
            last_export_dir: Mutex::new(None),
        })
    }

    fn allowed_app_data_vault(&self) -> Option<PathBuf> {
        self.allowed_app_data_vault
            .lock()
            .ok()
            .and_then(|g| g.clone())
    }

    /// Pins the app's own canonical `app_data_dir().join("vault")` during Tauri setup so macOS
    /// (`~/Library/Application Support/.../vault`) and Windows (`%APPDATA%\...\vault`) succeed
    /// while arbitrary `Library/`/`AppData/`/system directories remain blocked.
    pub fn pin_app_data_vault_root(&self, path: impl AsRef<Path>) -> Result<String, String> {
        let raw = path.as_ref();
        if !raw.exists() {
            return Err(format!("app data vault root does not exist: {}", raw.display()));
        }
        let canon = fs::canonicalize(raw)
            .map_err(|e| format!("failed to canonicalize app data vault {}: {e}", raw.display()))?;
        if !canon.is_dir() || canon.parent().is_none() {
            return Err(format!(
                "app data vault root is not a valid directory: {}",
                canon.display()
            ));
        }
        if !canon
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case("vault"))
        {
            return Err(format!(
                "app data vault root must end with 'vault': {}",
                canon.display()
            ));
        }
        let lower = normalize_policy_path(&canon.to_string_lossy()).ok_or_else(|| {
            format!(
                "refusing unsafe app data vault root: {}",
                canon.display()
            )
        })?;
        let home_roots = candidate_home_roots_lower();
        if is_forbidden_system_or_dotfile_root_lower(&lower, &home_roots) {
            return Err(format!(
                "refusing unsafe or system directory as app data vault root: {}",
                canon.display()
            ));
        }

        {
            let mut allow_guard = self
                .allowed_app_data_vault
                .lock()
                .map_err(|_| "failed to lock allowed_app_data_vault state".to_string())?;
            *allow_guard = Some(canon.clone());
        }
        self.set_vault_root(&canon)
    }

    pub fn get_last_export_dir(&self) -> Option<PathBuf> {
        self.last_export_dir
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .filter(|p| p.is_dir())
    }

    pub fn set_last_export_dir(&self, dir: PathBuf) {
        if dir.is_dir() {
            if let Ok(mut guard) = self.last_export_dir.lock() {
                *guard = Some(dir);
            }
        }
    }

    pub fn get_vault_root(&self) -> Result<String, String> {
        let guard = self
            .vault_root
            .lock()
            .map_err(|_| "failed to lock vault_root state".to_string())?;
        Ok(guard.display().to_string())
    }

    pub fn set_vault_root(&self, path: impl AsRef<Path>) -> Result<String, String> {
        let allowed_av = self.allowed_app_data_vault();
        let valid = validate_vault_root_with_allowed(path, allowed_av.as_deref())?;
        let mut guard = self
            .vault_root
            .lock()
            .map_err(|_| "failed to lock vault_root state".to_string())?;
        *guard = valid.clone();
        Ok(valid.display().to_string())
    }

    fn open_pinned_vault(&self, create_if_missing: bool) -> Result<WorkspaceVault, String> {
        let allowed_av = self.allowed_app_data_vault();
        let root = {
            let guard = self
                .vault_root
                .lock()
                .map_err(|_| "failed to lock vault_root state".to_string())?;
            guard.clone()
        };
        if is_forbidden_vault_root_str_with_allowed(&root.to_string_lossy(), allowed_av.as_deref())
        {
            return Err(format!(
                "pinned vault root is not allowed: {}",
                root.display()
            ));
        }
        let vault = if create_if_missing {
            WorkspaceVault::open_or_create(&root).map_err(|e| e.to_string())?
        } else {
            WorkspaceVault::open(&root).map_err(|e| e.to_string())?
        };
        if vault.root().parent().is_none()
            || is_forbidden_vault_root_str_with_allowed(
                &vault.root().to_string_lossy(),
                allowed_av.as_deref(),
            )
        {
            return Err(format!(
                "pinned vault root resolves to a forbidden directory: {}",
                vault.root().display()
            ));
        }
        Ok(vault)
    }

    pub fn read_workspace(&self, relative_path: &str) -> Result<serde_json::Value, String> {
        let vault = self.open_pinned_vault(false)?;
        vault
            .read_workspace(relative_path)
            .map_err(|e| e.to_string())
    }

    pub fn write_workspace(
        &self,
        relative_path: &str,
        workspace: &serde_json::Value,
    ) -> Result<String, String> {
        let vault = self.open_pinned_vault(true)?;
        let written = vault
            .write_workspace(relative_path, workspace)
            .map_err(|e| e.to_string())?;
        Ok(written.display().to_string())
    }

    pub fn read_vault_bytes(&self, relative_path: &str) -> Result<Vec<u8>, String> {
        let vault = self.open_pinned_vault(false)?;
        vault.read_bytes(relative_path).map_err(|e| e.to_string())
    }

    pub fn write_vault_bytes(&self, relative_path: &str, bytes: &[u8]) -> Result<String, String> {
        let vault = self.open_pinned_vault(true)?;
        let written = vault
            .write_bytes_atomic(relative_path, bytes)
            .map_err(|e| e.to_string())?;
        Ok(written.display().to_string())
    }

    pub fn list_data_files(&self) -> Result<Vec<VaultFileEntry>, String> {
        let vault = self.open_pinned_vault(false)?;
        vault.list_data_files().map_err(|e| e.to_string())
    }

    /// Allowlists a file opened via OS `RunEvent::Opened` or startup CLI arguments.
    /// Canonicalizes FIRST and validates the supported extension AFTER canonicalization
    /// so symlinks like `fake.pzfx -> /etc/passwd` can never be allowlisted.
    pub fn allowlist_opened_file(&self, path: impl AsRef<Path>) -> Result<OpenedFileEntry, String> {
        let p = path.as_ref();
        let canon = fs::canonicalize(p)
            .map_err(|e| format!("failed to canonicalize opened file {}: {e}", p.display()))?;
        if !canon.is_file() {
            return Err(format!("opened path is not a file: {}", canon.display()));
        }
        if !is_supported_sigcurve_file(&canon) {
            return Err(format!(
                "unsupported file type for OS open: {}",
                canon.display()
            ));
        }
        let name = canon
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown")
            .to_string();

        let mut guard = self
            .opened_files
            .lock()
            .map_err(|_| "failed to lock opened_files state".to_string())?;
        if !guard.contains(&canon) {
            guard.push(canon.clone());
        }

        Ok(OpenedFileEntry {
            path: canon.display().to_string(),
            name,
        })
    }

    pub fn get_opened_files(&self) -> Result<Vec<OpenedFileEntry>, String> {
        let guard = self
            .opened_files
            .lock()
            .map_err(|_| "failed to lock opened_files state".to_string())?;
        Ok(guard
            .iter()
            .map(|p| OpenedFileEntry {
                path: p.display().to_string(),
                name: p
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("unknown")
                    .to_string(),
            })
            .collect())
    }

    /// Reads bytes of a file ONLY if it was explicitly allowlisted via OS open events or startup args.
    /// Canonicalizes first, validates extension after canonicalization, opens once, and caps reads
    /// at `MAX_OPENED_FILE_BYTES` via `Read::take`.
    pub fn get_handoff_runtime_info(&self) -> Result<HandoffRuntimeInfo, String> {
        let guard = self
            .ws_bridge
            .lock()
            .map_err(|_| "failed to lock ws_bridge state".to_string())?;
        if let Some(handle) = guard.as_ref() {
            let st = handle.status();
            let rt_path = handle
                .runtime_file_path()
                .map(|p| p.display().to_string())
                .unwrap_or_else(|| default_desktop_runtime_path().display().to_string());
            Ok(HandoffRuntimeInfo {
                running: st.running,
                ws_url: st.url,
                runtime_file_path: rt_path,
            })
        } else {
            Ok(HandoffRuntimeInfo {
                running: false,
                ws_url: format!("ws://{DEFAULT_WS_HOST}:{DEFAULT_WS_PORT}"),
                runtime_file_path: default_desktop_runtime_path().display().to_string(),
            })
        }
    }

    pub fn shutdown_ws_bridge(&self) {
        if let Ok(mut guard) = self.ws_bridge.lock() {
            if let Some(mut handle) = guard.take() {
                handle.shutdown();
            }
        }
    }

    pub fn read_opened_file(&self, path: &str) -> Result<Vec<u8>, String> {
        self.read_opened_file_with_limit(path, MAX_OPENED_FILE_BYTES)
    }

    pub(crate) fn read_opened_file_with_limit(
        &self,
        path: &str,
        max_bytes: u64,
    ) -> Result<Vec<u8>, String> {
        let canon = fs::canonicalize(path)
            .map_err(|e| format!("opened file not accessible ({path}): {e}"))?;
        if !is_supported_sigcurve_file(&canon) {
            return Err(format!(
                "unsupported file type after canonicalization: {}",
                canon.display()
            ));
        }
        let allowed = {
            let guard = self
                .opened_files
                .lock()
                .map_err(|_| "failed to lock opened_files state".to_string())?;
            guard.contains(&canon)
        };
        if !allowed {
            return Err(format!(
                "access denied: file was not opened via OS file association or startup args: {path}"
            ));
        }

        let file =
            File::open(&canon).map_err(|e| format!("failed to open allowlisted file: {e}"))?;
        let meta = file
            .metadata()
            .map_err(|e| format!("failed to inspect allowlisted file: {e}"))?;
        if !meta.is_file() {
            return Err(format!(
                "opened path is not a regular file: {}",
                canon.display()
            ));
        }
        if meta.len() > max_bytes {
            return Err(format!(
                "opened file exceeds maximum allowed size of {max_bytes} bytes (got {} bytes)",
                meta.len()
            ));
        }

        let cap = usize::try_from(meta.len().min(max_bytes)).unwrap_or(0);
        let mut buf = Vec::with_capacity(cap);
        let mut limited = file.take(max_bytes.saturating_add(1));
        limited
            .read_to_end(&mut buf)
            .map_err(|e| format!("failed to read opened file: {e}"))?;
        if (buf.len() as u64) > max_bytes {
            return Err(format!(
                "opened file exceeds maximum allowed size of {max_bytes} bytes"
            ));
        }
        Ok(buf)
    }
}

/// Scans startup CLI args (e.g. Windows / Linux double-click launches) and allowlists any valid
/// SigCurve / Prism / tabular files in `DesktopState`.
pub fn register_startup_file_args(state: &DesktopState, args: &[String]) -> Vec<OpenedFileEntry> {
    let mut opened = Vec::new();
    for arg in args {
        if arg.starts_with('-') || arg.trim().is_empty() {
            continue;
        }
        let path = PathBuf::from(arg);
        if let Ok(entry) = state.allowlist_opened_file(&path) {
            opened.push(entry);
        }
    }
    opened
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalAiCliInfo {
    pub id: String,
    pub label: String,
    pub available: bool,
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LocalCliPromptResult {
    pub ok: bool,
    pub cli_id: String,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
}

const MAX_LOCAL_CLI_PROMPT_BYTES: usize = 128 * 1024;
const MAX_LOCAL_CLI_MODEL_BYTES: usize = 128;
const LOCAL_CLI_TIMEOUT_SECS: u64 = 90;
const LOCAL_CLI_HIGH_EFFORT_TIMEOUT_SECS: u64 = 180;
pub const MAX_LOCAL_CLI_OUTPUT_BYTES: usize = 2 * 1024 * 1024;

fn resolve_local_cli_binary(bin_name: &str) -> Option<PathBuf> {
    let mut candidate_dirs: Vec<PathBuf> = Vec::new();
    if let Some(path_os) = std::env::var_os("PATH") {
        candidate_dirs.extend(std::env::split_paths(&path_os));
    }
    #[cfg(unix)]
    {
        candidate_dirs.push(PathBuf::from("/opt/homebrew/bin"));
        candidate_dirs.push(PathBuf::from("/usr/local/bin"));
        if let Ok(home) = std::env::var("HOME") {
            let h = PathBuf::from(home);
            candidate_dirs.push(h.join(".local/bin"));
            candidate_dirs.push(h.join(".npm-global/bin"));
            candidate_dirs.push(h.join(".volta/bin"));
            candidate_dirs.push(h.join("bin"));
        }
    }
    #[cfg(windows)]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            candidate_dirs.push(PathBuf::from(appdata).join("npm"));
        }
        if let Ok(local_app) = std::env::var("LOCALAPPDATA") {
            candidate_dirs.push(PathBuf::from(local_app).join("Programs"));
        }
    }

    let names: Vec<String> = if cfg!(windows) {
        vec![
            format!("{bin_name}.exe"),
            format!("{bin_name}.cmd"),
            bin_name.to_string(),
        ]
    } else {
        vec![bin_name.to_string()]
    };

    for dir in candidate_dirs {
        for name in &names {
            let full = dir.join(name);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    None
}

pub fn detect_local_ai_clis_list() -> Vec<LocalAiCliInfo> {
    let specs: [(&str, &str); 3] = [
        ("claude", "Claude Code CLI"),
        ("codex", "Codex CLI"),
        ("gemini", "Gemini CLI"),
    ];
    specs
        .into_iter()
        .map(|(id, label)| {
            let found = resolve_local_cli_binary(id);
            LocalAiCliInfo {
                id: id.to_string(),
                label: label.to_string(),
                available: found.is_some(),
                path: found.map(|p| p.to_string_lossy().to_string()),
            }
        })
        .collect()
}

fn validate_local_cli_model(model: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = model else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_LOCAL_CLI_MODEL_BYTES {
        return Err(format!(
            "Model identifier exceeds {MAX_LOCAL_CLI_MODEL_BYTES} characters."
        ));
    }
    if trimmed.starts_with('-') {
        return Err("Model identifier cannot start with '-'.".to_string());
    }
    if !trimmed.chars().next().is_some_and(|c| c.is_ascii_alphanumeric()) {
        return Err("Model identifier must start with an ASCII letter or digit.".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':' | '/' | '@' | '[' | ']'))
    {
        return Err(
            "Model identifier contains unsupported characters. Use letters, digits, or . _ - : / @ [ ]."
                .to_string(),
        );
    }
    Ok(Some(trimmed.to_string()))
}

fn validate_local_cli_effort(
    cli_id: &str,
    effort: Option<&str>,
) -> Result<Option<&'static str>, String> {
    let Some(raw) = effort else {
        return Ok(None);
    };
    let normalized = raw.trim().to_ascii_lowercase();
    if normalized.is_empty() || normalized == "default" {
        return Ok(None);
    }
    match cli_id {
        "claude" => match normalized.as_str() {
            "low" => Ok(Some("low")),
            "medium" => Ok(Some("medium")),
            "high" => Ok(Some("high")),
            "xhigh" => Ok(Some("xhigh")),
            "max" => Ok(Some("max")),
            other => Err(format!(
                "Unsupported Claude CLI effort '{other}'. Allowed: low, medium, high, xhigh, max."
            )),
        },
        "codex" => match normalized.as_str() {
            "minimal" => Ok(Some("minimal")),
            "low" => Ok(Some("low")),
            "medium" => Ok(Some("medium")),
            "high" => Ok(Some("high")),
            "xhigh" => Ok(Some("xhigh")),
            "max" => Ok(Some("max")),
            other => Err(format!(
                "Unsupported Codex CLI effort '{other}'. Allowed: minimal, low, medium, high, xhigh, max."
            )),
        },
        "gemini" => Err(
            "Gemini CLI does not support a CLI effort flag. Leave effort on Default or use Cloud BYOK."
                .to_string(),
        ),
        other => Err(format!(
            "Unsupported local AI CLI '{other}'. Allowed: claude, codex, gemini."
        )),
    }
}

pub fn validate_local_cli_request(
    state: &IntegrationState,
    cli_id: &str,
    prompt: &str,
    model: Option<&str>,
    effort: Option<&str>,
) -> Result<(&'static str, Vec<String>), String> {
    if state.is_strict_offline() {
        return Err(
            "Strict Offline Mode blocks cloud-backed local AI CLIs. Use Local Ollama (127.0.0.1:11434) or disable Strict Offline Mode."
                .to_string(),
        );
    }
    if prompt.trim().is_empty() {
        return Err("Prompt cannot be empty.".to_string());
    }
    if prompt.len() > MAX_LOCAL_CLI_PROMPT_BYTES {
        return Err(format!(
            "Prompt exceeds {} KB local CLI limit.",
            MAX_LOCAL_CLI_PROMPT_BYTES / 1024
        ));
    }
    let validated_model = validate_local_cli_model(model)?;
    let validated_effort = validate_local_cli_effort(cli_id, effort)?;
    match cli_id {
        "claude" => {
            let mut args = vec![
                "-p".to_string(),
                "--output-format".to_string(),
                "text".to_string(),
            ];
            if let Some(m) = validated_model {
                args.push("--model".to_string());
                args.push(m);
            }
            if let Some(e) = validated_effort {
                args.push("--effort".to_string());
                args.push(e.to_string());
            }
            Ok(("claude", args))
        }
        "codex" => {
            let mut args = vec!["exec".to_string()];
            if let Some(m) = validated_model {
                args.push("--model".to_string());
                args.push(m);
            }
            if let Some(e) = validated_effort {
                args.push("-c".to_string());
                args.push(format!("model_reasoning_effort=\"{e}\""));
            }
            args.push("-".to_string());
            Ok(("codex", args))
        }
        "gemini" => {
            let mut args = Vec::new();
            if let Some(m) = validated_model {
                args.push("--model".to_string());
                args.push(m);
            }
            args.push("-p".to_string());
            args.push(String::new());
            Ok(("gemini", args))
        }
        other => Err(format!(
            "Unsupported local AI CLI '{other}'. Allowed: claude, codex, gemini."
        )),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCliStreamEvent {
    pub request_id: String,
    /// `"status"` | `"tool_start"` | `"delta"` | `"done"` | `"error"`
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phase: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

enum ClaudeStreamLine {
    TextDelta(String),
    ThinkingDelta,
    ToolUseStart(String),
    AssistantSnapshot(String),
    Result(String),
    Control,
    PlainText,
}

fn parse_claude_stream_line(raw_line: &str) -> ClaudeStreamLine {
    let trimmed = raw_line.trim();
    if trimmed.is_empty() || !trimmed.starts_with('{') {
        return ClaudeStreamLine::PlainText;
    }
    let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return ClaudeStreamLine::PlainText;
    };
    let Some(frame_type) = val.get("type").and_then(|v| v.as_str()) else {
        return ClaudeStreamLine::PlainText;
    };
    match frame_type {
        "stream_event" => {
            let Some(event) = val.get("event") else {
                return ClaudeStreamLine::Control;
            };
            match event.get("type").and_then(|v| v.as_str()) {
                Some("content_block_delta") => {
                    let Some(delta) = event.get("delta") else {
                        return ClaudeStreamLine::Control;
                    };
                    match delta.get("type").and_then(|v| v.as_str()) {
                        Some("text_delta") => delta
                            .get("text")
                            .and_then(|v| v.as_str())
                            .filter(|s| !s.is_empty())
                            .map(|s| ClaudeStreamLine::TextDelta(s.to_string()))
                            .unwrap_or(ClaudeStreamLine::Control),
                        Some("thinking_delta") => ClaudeStreamLine::ThinkingDelta,
                        _ => ClaudeStreamLine::Control,
                    }
                }
                Some("content_block_start") => {
                    let Some(cb) = event.get("content_block") else {
                        return ClaudeStreamLine::Control;
                    };
                    if cb.get("type").and_then(|v| v.as_str()) == Some("tool_use") {
                        if let Some(name) = cb.get("name").and_then(|v| v.as_str()) {
                            if !name.is_empty() {
                                return ClaudeStreamLine::ToolUseStart(name.to_string());
                            }
                        }
                    }
                    ClaudeStreamLine::Control
                }
                _ => ClaudeStreamLine::Control,
            }
        }
        "assistant" => {
            if let Some(blocks) = val
                .get("message")
                .and_then(|m| m.get("content"))
                .and_then(|c| c.as_array())
            {
                let mut combined = String::new();
                for block in blocks {
                    if block.get("type").and_then(|v| v.as_str()) == Some("text") {
                        if let Some(text) = block.get("text").and_then(|v| v.as_str()) {
                            combined.push_str(text);
                        }
                    }
                }
                if !combined.is_empty() {
                    return ClaudeStreamLine::AssistantSnapshot(combined);
                }
            }
            ClaudeStreamLine::Control
        }
        "result" => ClaudeStreamLine::Result(
            val.get("result")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string(),
        ),
        "system" | "user" | "rate_limit_event" => ClaudeStreamLine::Control,
        _ => ClaudeStreamLine::PlainText,
    }
}

fn push_bounded_str(out: &mut String, piece: &str, max_bytes: usize, truncated: &mut bool) {
    if piece.is_empty() {
        return;
    }
    let remaining = max_bytes.saturating_sub(out.len());
    if remaining == 0 {
        *truncated = true;
        return;
    }
    if piece.len() <= remaining {
        out.push_str(piece);
    } else {
        *truncated = true;
        let mut end = remaining;
        while end > 0 && !piece.is_char_boundary(end) {
            end -= 1;
        }
        out.push_str(&piece[..end]);
    }
}

fn read_bounded_cli_stdout_streaming<R: Read>(
    reader: R,
    max_bytes: usize,
    claude_ndjson: bool,
    request_id: String,
    on_event: Option<Arc<dyn Fn(LocalCliStreamEvent) + Send + Sync>>,
) -> String {
    let mut buf_reader = BufReader::new(reader);
    let mut raw_line = String::new();
    let mut streamed = String::new();
    let mut plain = String::new();
    let mut truncated = false;
    let mut saw_claude_frame = false;
    let mut saw_text_delta = false;
    let mut needs_turn_break = false;
    let mut in_thinking = false;
    let mut last_assistant: Option<String> = None;
    let mut final_result: Option<String> = None;

    let emit = |ev: LocalCliStreamEvent| {
        if let Some(cb) = &on_event {
            cb(ev);
        }
    };

    loop {
        raw_line.clear();
        match buf_reader.read_line(&mut raw_line) {
            Ok(0) => break,
            Ok(_) => {
                if claude_ndjson {
                    match parse_claude_stream_line(&raw_line) {
                        ClaudeStreamLine::TextDelta(delta) => {
                            saw_claude_frame = true;
                            saw_text_delta = true;
                            in_thinking = false;
                            let safe = crate::integrations::redact_secrets(&delta);
                            let mut emit_chunk = String::new();
                            if needs_turn_break
                                && !streamed.is_empty()
                                && !streamed.ends_with('\n')
                            {
                                push_bounded_str(&mut streamed, "\n\n", max_bytes, &mut truncated);
                                emit_chunk.push_str("\n\n");
                            }
                            needs_turn_break = false;
                            push_bounded_str(&mut streamed, &safe, max_bytes, &mut truncated);
                            emit_chunk.push_str(&safe);
                            if !emit_chunk.is_empty() {
                                emit(LocalCliStreamEvent {
                                    request_id: request_id.clone(),
                                    kind: "delta".to_string(),
                                    phase: Some("Responding…".to_string()),
                                    tool: None,
                                    text: Some(emit_chunk),
                                });
                            }
                        }
                        ClaudeStreamLine::ThinkingDelta => {
                            saw_claude_frame = true;
                            if !in_thinking {
                                in_thinking = true;
                                emit(LocalCliStreamEvent {
                                    request_id: request_id.clone(),
                                    kind: "status".to_string(),
                                    phase: Some("Reasoning…".to_string()),
                                    tool: None,
                                    text: None,
                                });
                            }
                        }
                        ClaudeStreamLine::ToolUseStart(name) => {
                            saw_claude_frame = true;
                            in_thinking = false;
                            needs_turn_break = true;
                            let clean_name = name
                                .strip_prefix("mcp__sigcurve__")
                                .unwrap_or(&name)
                                .to_string();
                            emit(LocalCliStreamEvent {
                                request_id: request_id.clone(),
                                kind: "tool_start".to_string(),
                                phase: Some(format!("Running {clean_name}…")),
                                tool: Some(clean_name),
                                text: None,
                            });
                        }
                        ClaudeStreamLine::AssistantSnapshot(text) => {
                            saw_claude_frame = true;
                            last_assistant = Some(crate::integrations::redact_secrets(&text));
                        }
                        ClaudeStreamLine::Result(text) => {
                            saw_claude_frame = true;
                            if !text.is_empty() {
                                final_result = Some(crate::integrations::redact_secrets(&text));
                            }
                        }
                        ClaudeStreamLine::Control => {
                            saw_claude_frame = true;
                        }
                        ClaudeStreamLine::PlainText => {
                            let safe = crate::integrations::redact_secrets(&raw_line);
                            push_bounded_str(&mut plain, &safe, max_bytes, &mut truncated);
                            if !saw_claude_frame && !safe.is_empty() {
                                emit(LocalCliStreamEvent {
                                    request_id: request_id.clone(),
                                    kind: "delta".to_string(),
                                    phase: Some("Responding…".to_string()),
                                    tool: None,
                                    text: Some(safe),
                                });
                            }
                        }
                    }
                } else {
                    let safe = crate::integrations::redact_secrets(&raw_line);
                    push_bounded_str(&mut plain, &safe, max_bytes, &mut truncated);
                    if !safe.is_empty() {
                        emit(LocalCliStreamEvent {
                            request_id: request_id.clone(),
                            kind: "delta".to_string(),
                            phase: Some("Responding…".to_string()),
                            tool: None,
                            text: Some(safe),
                        });
                    }
                }
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }

    let mut out = if claude_ndjson && saw_claude_frame {
        if !saw_text_delta {
            if let Some(ref res) = final_result {
                if !res.is_empty() {
                    emit(LocalCliStreamEvent {
                        request_id: request_id.clone(),
                        kind: "delta".to_string(),
                        phase: Some("Responding…".to_string()),
                        tool: None,
                        text: Some(res.clone()),
                    });
                }
            } else if let Some(ref snap) = last_assistant {
                if !snap.is_empty() {
                    emit(LocalCliStreamEvent {
                        request_id: request_id.clone(),
                        kind: "delta".to_string(),
                        phase: Some("Responding…".to_string()),
                        tool: None,
                        text: Some(snap.clone()),
                    });
                }
            }
        }
        if !streamed.trim().is_empty() {
            streamed
        } else if let Some(res) = final_result.filter(|s| !s.trim().is_empty()) {
            res
        } else {
            last_assistant.unwrap_or_default()
        }
    } else {
        plain
    };
    if truncated {
        out.push_str("\n[output truncated at limit]");
    }
    out
}

fn read_bounded_stream<R: Read>(mut reader: R, max_bytes: usize) -> String {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let remaining = max_bytes.saturating_sub(buf.len());
                if remaining > 0 {
                    let to_copy = n.min(remaining);
                    buf.extend_from_slice(&chunk[..to_copy]);
                }
                if n > remaining {
                    truncated = true;
                }
            }
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    let mut text = String::from_utf8_lossy(&buf).into_owned();
    if truncated {
        text.push_str("\n[output truncated at limit]");
    }
    text
}

#[cfg(test)]
pub(crate) fn run_cli_process_with_limits(
    bin_path: &Path,
    bin_name: &str,
    args: &[&str],
    cli_id: String,
    prompt: String,
    timeout: std::time::Duration,
    max_output_bytes: usize,
) -> Result<LocalCliPromptResult, String> {
    run_cli_process_with_limits_streaming(
        bin_path,
        bin_name,
        args,
        cli_id,
        prompt,
        timeout,
        max_output_bytes,
        None,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn run_cli_process_with_limits_streaming(
    bin_path: &Path,
    bin_name: &str,
    args: &[&str],
    cli_id: String,
    prompt: String,
    timeout: std::time::Duration,
    max_output_bytes: usize,
    request_id: Option<&str>,
    on_event: Option<Arc<dyn Fn(LocalCliStreamEvent) + Send + Sync>>,
) -> Result<LocalCliPromptResult, String> {
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    let req_id_owned = request_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("local-cli-stream")
        .to_string();

    let mut child = Command::new(bin_path)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to launch {bin_name}: {e}"))?;

    if let Some(cb) = &on_event {
        cb(LocalCliStreamEvent {
            request_id: req_id_owned.clone(),
            kind: "status".to_string(),
            phase: Some("Thinking…".to_string()),
            tool: None,
            text: None,
        });
    }

    let stdin_pipe = child.stdin.take();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    // Start bounded stdout/stderr reader threads BEFORE writing stdin so the child can never
    // deadlock on full OS pipe buffers when emitting output while reading large prompts.
    let claude_ndjson = cli_id == "claude";
    let stream_req_id = req_id_owned.clone();
    let stream_cb = on_event.clone();
    let stdout_thread = std::thread::spawn(move || match stdout_pipe {
        Some(r) => read_bounded_cli_stdout_streaming(
            r,
            max_output_bytes,
            claude_ndjson,
            stream_req_id,
            stream_cb,
        ),
        None => String::new(),
    });
    let stderr_thread = std::thread::spawn(move || match stderr_pipe {
        Some(r) => read_bounded_stream(r, max_output_bytes),
        None => String::new(),
    });

    // Write stdin on a dedicated thread under the same deadline watchdog so a child that stalls
    // without draining stdin can never wedge the Tokio blocking thread or bypass timeout kills.
    let start = Instant::now();
    let stdin_thread = std::thread::spawn(move || {
        if let Some(mut stdin) = stdin_pipe {
            let _ = stdin.write_all(prompt.as_bytes());
            let _ = stdin.flush();
            // Explicitly drop stdin so the child observes EOF.
            drop(stdin);
        }
    });

    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    if let Some(cb) = &on_event {
                        cb(LocalCliStreamEvent {
                            request_id: req_id_owned.clone(),
                            kind: "done".to_string(),
                            phase: None,
                            tool: None,
                            text: None,
                        });
                    }
                    return Err(format!(
                        "Local CLI '{bin_name}' timed out after {}s.",
                        timeout.as_secs()
                    ));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                if let Some(cb) = &on_event {
                    cb(LocalCliStreamEvent {
                        request_id: req_id_owned.clone(),
                        kind: "done".to_string(),
                        phase: None,
                        tool: None,
                        text: None,
                    });
                }
                return Err(format!("Failed waiting for {bin_name}: {e}"));
            }
        }
    };

    let _ = stdin_thread.join();
    let raw_stdout = stdout_thread.join().unwrap_or_default();
    let raw_stderr = stderr_thread.join().unwrap_or_default();
    let stdout = crate::integrations::redact_secrets(&raw_stdout);
    let stderr = crate::integrations::redact_secrets(&raw_stderr);
    if let Some(cb) = &on_event {
        cb(LocalCliStreamEvent {
            request_id: req_id_owned,
            kind: "done".to_string(),
            phase: None,
            tool: None,
            text: None,
        });
    }
    Ok(LocalCliPromptResult {
        ok: status.success(),
        cli_id,
        stdout,
        stderr,
        exit_code: status.code(),
    })
}

pub async fn execute_local_cli_prompt(
    state: &IntegrationState,
    cli_id: String,
    prompt: String,
    model: Option<String>,
    effort: Option<String>,
) -> Result<LocalCliPromptResult, String> {
    execute_local_cli_prompt_streaming(state, cli_id, prompt, model, effort, None, None).await
}

pub async fn execute_local_cli_prompt_streaming(
    state: &IntegrationState,
    cli_id: String,
    prompt: String,
    model: Option<String>,
    effort: Option<String>,
    request_id: Option<String>,
    on_event: Option<Arc<dyn Fn(LocalCliStreamEvent) + Send + Sync>>,
) -> Result<LocalCliPromptResult, String> {
    let (bin_name, mut args) = validate_local_cli_request(
        state,
        &cli_id,
        &prompt,
        model.as_deref(),
        effort.as_deref(),
    )?;
    if cli_id == "claude" {
        if let Some(pos) = args
            .windows(2)
            .position(|w| w == ["--output-format", "text"])
        {
            args[pos + 1] = "stream-json".to_string();
            args.insert(pos + 2, "--verbose".to_string());
            args.insert(pos + 3, "--include-partial-messages".to_string());
        }
    }
    let bin_path = resolve_local_cli_binary(bin_name).ok_or_else(|| {
        format!(
            "Local CLI '{bin_name}' was not found in PATH. Install it or switch to Local Ollama / Copy Context Pack."
        )
    })?;

    let timeout_secs = match effort.as_deref().map(|e| e.trim().to_ascii_lowercase()) {
        Some(ref e) if matches!(e.as_str(), "high" | "xhigh" | "max") => {
            LOCAL_CLI_HIGH_EFFORT_TIMEOUT_SECS
        }
        _ => LOCAL_CLI_TIMEOUT_SECS,
    };

    let cli_id_owned = cli_id.clone();
    tokio::task::spawn_blocking(move || {
        let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
        run_cli_process_with_limits_streaming(
            &bin_path,
            bin_name,
            &arg_refs,
            cli_id_owned,
            prompt,
            std::time::Duration::from_secs(timeout_secs),
            MAX_LOCAL_CLI_OUTPUT_BYTES,
            request_id.as_deref(),
            on_event,
        )
    })
    .await
    .map_err(|e| format!("Local CLI task failed: {e}"))?
}

pub mod commands {
    use super::*;

    pub fn ensure_main_window_label(label: &str) -> Result<(), String> {
        if label != "main" {
            return Err(format!(
                "command is restricted to the main window (caller: '{label}')"
            ));
        }
        Ok(())
    }

    fn require_main_window(window: &tauri::WebviewWindow) -> Result<(), String> {
        ensure_main_window_label(window.label())
    }

    #[tauri::command]
    pub fn vault_get_root(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
    ) -> Result<String, String> {
        require_main_window(&window)?;
        state.get_vault_root()
    }

    #[tauri::command]
    pub fn vault_set_root(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
        path: String,
    ) -> Result<String, String> {
        require_main_window(&window)?;
        state.set_vault_root(path)
    }

    #[tauri::command]
    pub fn vault_read_workspace(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
        relative_path: String,
    ) -> Result<serde_json::Value, String> {
        require_main_window(&window)?;
        state.read_workspace(&relative_path)
    }

    #[tauri::command]
    pub fn vault_write_workspace(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
        relative_path: String,
        workspace: serde_json::Value,
    ) -> Result<String, String> {
        require_main_window(&window)?;
        state.write_workspace(&relative_path, &workspace)
    }

    #[tauri::command]
    pub fn vault_read_bytes(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
        relative_path: String,
    ) -> Result<Vec<u8>, String> {
        require_main_window(&window)?;
        state.read_vault_bytes(&relative_path)
    }

    #[tauri::command]
    pub fn vault_write_bytes(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
        relative_path: String,
        bytes: Vec<u8>,
    ) -> Result<String, String> {
        require_main_window(&window)?;
        state.write_vault_bytes(&relative_path, &bytes)
    }

    #[tauri::command]
    pub fn vault_list_files(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
    ) -> Result<Vec<VaultFileEntry>, String> {
        require_main_window(&window)?;
        state.list_data_files()
    }

    pub fn install_agent_configs_ipc(
        targets: Vec<AgentTarget>,
        config_dir: Option<String>,
        dry_run: Option<bool>,
    ) -> Result<Vec<InstallReport>, String> {
        install_agent_configs_ipc_with_resource_dir(targets, config_dir, dry_run, None)
    }

    pub fn install_agent_configs_ipc_with_resource_dir(
        targets: Vec<AgentTarget>,
        config_dir: Option<String>,
        dry_run: Option<bool>,
        resource_dir: Option<&Path>,
    ) -> Result<Vec<InstallReport>, String> {
        install_agent_configs_ipc_with_options(targets, config_dir, dry_run, resource_dir, None)
    }

    pub fn install_agent_configs_ipc_with_options(
        targets: Vec<AgentTarget>,
        config_dir: Option<String>,
        dry_run: Option<bool>,
        resource_dir: Option<&Path>,
        workspace_root: Option<&Path>,
    ) -> Result<Vec<InstallReport>, String> {
        if config_dir.is_some() {
            return Err("custom config_dir override is not permitted over IPC".to_string());
        }
        install_targets_with_options(
            &targets,
            dry_run.unwrap_or(false),
            resource_dir,
            workspace_root,
        )
        .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub fn install_agent_configs(
        app_handle: tauri::AppHandle,
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
        targets: Vec<AgentTarget>,
        config_dir: Option<String>,
        dry_run: Option<bool>,
        workspace_root: Option<String>,
    ) -> Result<Vec<InstallReport>, String> {
        use tauri::Manager;
        require_main_window(&window)?;
        let resource_dir = app_handle.path().resource_dir().ok();
        let active_vault = match workspace_root.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(explicit) => Some(PathBuf::from(explicit)),
            None => state.get_vault_root().ok().map(PathBuf::from),
        };
        install_agent_configs_ipc_with_options(
            targets,
            config_dir,
            dry_run,
            resource_dir.as_deref(),
            active_vault.as_deref(),
        )
    }

    /// Native OS "Save As..." file picker command.
    /// Opens inside `DesktopState::last_export_dir` (when set), writes bytes atomically while
    /// refusing symlinks and NUL bytes, remembers the chosen parent folder, and returns
    /// `Ok(Some(saved_absolute_path))` or `Ok(None)` if the user cancelled.
    #[tauri::command]
    pub async fn save_file_with_dialog(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
        suggested_filename: String,
        mime_type: String,
        base64_content: String,
    ) -> Result<Option<String>, String> {
        require_main_window(&window)?;
        let clean_name = sanitize_suggested_filename(&suggested_filename);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(base64_content.trim())
            .map_err(|e| format!("invalid base64 export payload: {e}"))?;
        if (bytes.len() as u64) > MAX_OPENED_FILE_BYTES {
            return Err(format!(
                "export payload exceeds maximum allowed size of {MAX_OPENED_FILE_BYTES} bytes"
            ));
        }

        let mut dialog = rfd::AsyncFileDialog::new().set_file_name(&clean_name);
        if let Some(last_dir) = state.get_last_export_dir() {
            dialog = dialog.set_directory(last_dir);
        }
        for (label, exts) in export_dialog_filters(&clean_name, &mime_type) {
            dialog = dialog.add_filter(label, &exts);
        }

        let picked = dialog.save_file().await;
        let Some(file_handle) = picked else {
            return Ok(None);
        };

        let target_path = file_handle.path().to_path_buf();
        let written = write_export_file_safe(&target_path, &bytes)?;
        if let Some(parent) = written.parent() {
            state.set_last_export_dir(parent.to_path_buf());
        }
        Ok(Some(written.display().to_string()))
    }

    #[tauri::command]
    pub fn detect_agent_configs(
        window: tauri::WebviewWindow,
    ) -> Result<Vec<AgentTargetStatus>, String> {
        require_main_window(&window)?;
        detect_targets().map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub fn ws_bridge_status(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
    ) -> Result<WsBridgeStatus, String> {
        require_main_window(&window)?;
        let guard = state
            .ws_bridge
            .lock()
            .map_err(|_| "failed to lock ws_bridge state".to_string())?;
        if let Some(handle) = guard.as_ref() {
            Ok(handle.status())
        } else {
            Ok(WsBridgeStatus {
                running: false,
                host: DEFAULT_WS_HOST.to_string(),
                port: DEFAULT_WS_PORT,
                url: format!("ws://{DEFAULT_WS_HOST}:{DEFAULT_WS_PORT}"),
                connected_clients: 0,
                allowed_origins: allowed_origin_patterns(),
            })
        }
    }

    #[tauri::command]
    pub fn ws_bridge_broadcast(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
        payload: String,
    ) -> Result<(), String> {
        require_main_window(&window)?;
        let guard = state
            .ws_bridge
            .lock()
            .map_err(|_| "failed to lock ws_bridge state".to_string())?;
        let handle = guard
            .as_ref()
            .ok_or_else(|| "WS bridge is not currently running".to_string())?;
        handle.broadcast(payload)
    }

    #[tauri::command]
    pub fn get_handoff_runtime_info(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
    ) -> Result<HandoffRuntimeInfo, String> {
        require_main_window(&window)?;
        state.get_handoff_runtime_info()
    }

    #[tauri::command]
    pub fn get_ws_bridge_auth_token(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
    ) -> Result<Option<String>, String> {
        require_main_window(&window)?;
        let guard = state
            .ws_bridge
            .lock()
            .map_err(|_| "failed to lock ws_bridge state".to_string())?;
        Ok(guard.as_ref().map(|h| h.handoff_token().to_string()))
    }

    #[tauri::command]
    pub fn write_osi_handoff_to_vault(
        window: tauri::WebviewWindow,
        input: DesktopVaultHandoffInput,
    ) -> Result<DesktopVaultHandoffResult, String> {
        require_main_window(&window)?;
        let osi_root = try_default_osi_vault_root()?;
        write_osi_handoff_v2_to_dir(&osi_root, &input)
    }

    #[tauri::command]
    pub fn get_strict_offline(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, IntegrationState>,
    ) -> Result<bool, String> {
        require_main_window(&window)?;
        Ok(state.is_strict_offline())
    }

    #[tauri::command]
    pub fn set_strict_offline(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, IntegrationState>,
        enabled: bool,
    ) -> Result<bool, String> {
        require_main_window(&window)?;
        Ok(state.set_strict_offline(enabled))
    }

    #[tauri::command]
    pub async fn notion_api_request(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, IntegrationState>,
        req: NotionApiRequest,
    ) -> Result<NotionApiResponse, String> {
        require_main_window(&window)?;
        execute_notion_request(&state, req).await
    }

    #[tauri::command]
    pub async fn llm_api_request(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, IntegrationState>,
        req: LlmApiRequest,
    ) -> Result<LlmApiResponse, String> {
        require_main_window(&window)?;
        execute_llm_request(&state, req).await
    }

    #[tauri::command]
    pub async fn check_latest_release(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, IntegrationState>,
    ) -> Result<LatestReleaseInfo, String> {
        require_main_window(&window)?;
        let current_version = env!("CARGO_PKG_VERSION");
        let osi_url = build_osi_update_check_url(current_version);
        match fetch_latest_release_checked(&state, &osi_url, current_version).await {
            Ok(info) => Ok(info),
            Err(_) if !state.is_strict_offline() => {
                fetch_latest_release_checked(&state, GITHUB_LATEST_RELEASE_URL, current_version)
                    .await
            }
            Err(err) => Err(err),
        }
    }

    #[tauri::command]
    pub fn detect_local_ai_clis(
        window: tauri::WebviewWindow,
    ) -> Result<Vec<LocalAiCliInfo>, String> {
        require_main_window(&window)?;
        Ok(detect_local_ai_clis_list())
    }

    #[tauri::command]
    pub async fn run_local_cli_prompt(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, IntegrationState>,
        cli_id: String,
        prompt: String,
        model: Option<String>,
        effort: Option<String>,
        request_id: Option<String>,
    ) -> Result<LocalCliPromptResult, String> {
        use tauri::Emitter as _;
        require_main_window(&window)?;
        let stream_window = window.clone();
        let on_event: Arc<dyn Fn(LocalCliStreamEvent) + Send + Sync> = Arc::new(move |ev| {
            let _ = stream_window.emit("sigcurve://local-cli-stream", ev);
        });
        execute_local_cli_prompt_streaming(
            &state,
            cli_id,
            prompt,
            model,
            effort,
            request_id,
            Some(on_event),
        )
        .await
    }

    #[tauri::command]
    pub fn open_release_url(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, IntegrationState>,
        url: String,
    ) -> Result<(), String> {
        require_main_window(&window)?;
        let validated = validate_open_release_url(&state, &url)?;
        let target = validated.as_str();

        #[cfg(target_os = "macos")]
        let spawn_res = std::process::Command::new("open").arg(target).spawn();

        #[cfg(target_os = "windows")]
        let spawn_res = std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", target])
            .spawn();

        #[cfg(all(unix, not(target_os = "macos")))]
        let spawn_res = std::process::Command::new("xdg-open").arg(target).spawn();

        spawn_res
            .map(|_| ())
            .map_err(|e| format!("Failed to open browser for release link: {e}"))
    }

    #[derive(Debug, Clone, Serialize)]
    #[serde(rename_all = "camelCase")]
    pub struct SignedUpdateProgress {
        pub phase: &'static str,
        pub downloaded_bytes: u64,
        pub total_bytes: Option<u64>,
    }

    /// 1-click Ed25519-signed in-app updater via `tauri-plugin-updater` + `tauri-plugin-process`.
    /// Strictly blocked when Strict Offline Mode is enabled. Returns `NO_SIGNED_MANIFEST:` on 404
    /// so the UI can transparently fall back to opening the verified release page.
    #[tauri::command]
    pub async fn install_signed_update(
        app: tauri::AppHandle,
        window: tauri::WebviewWindow,
        integration: tauri::State<'_, IntegrationState>,
    ) -> Result<(), String> {
        use std::sync::atomic::{AtomicU64, Ordering};
        use tauri::Emitter;
        use tauri_plugin_updater::UpdaterExt;

        require_main_window(&window)?;
        if integration.is_strict_offline() {
            return Err(
                "Strict Offline Mode is active: signed in-app updates are blocked.".to_string(),
            );
        }
        let updater = app
            .updater()
            .map_err(|e| format!("Updater unavailable: {e}"))?;
        let maybe_update = updater.check().await.map_err(|e| {
            let msg = e.to_string();
            let lower = msg.to_ascii_lowercase();
            if lower.contains("404")
                || lower.contains("not found")
                || lower.contains("could not fetch a valid release json")
            {
                format!("NO_SIGNED_MANIFEST: {msg}")
            } else {
                format!("Signed update check failed: {msg}")
            }
        })?;
        let Some(update) = maybe_update else {
            return Err("UP_TO_DATE: Already running the latest signed release.".to_string());
        };

        let _ = app.emit(
            "sigcurve:update-progress",
            SignedUpdateProgress {
                phase: "started",
                downloaded_bytes: 0,
                total_bytes: None,
            },
        );
        let downloaded = AtomicU64::new(0);
        let app_chunk = app.clone();
        let app_finish = app.clone();
        update
            .download_and_install(
                move |chunk_len, content_len| {
                    let total_so_far =
                        downloaded.fetch_add(chunk_len as u64, Ordering::Relaxed) + chunk_len as u64;
                    let _ = app_chunk.emit(
                        "sigcurve:update-progress",
                        SignedUpdateProgress {
                            phase: "progress",
                            downloaded_bytes: total_so_far,
                            total_bytes: content_len,
                        },
                    );
                },
                move || {
                    let _ = app_finish.emit(
                        "sigcurve:update-progress",
                        SignedUpdateProgress {
                            phase: "finished",
                            downloaded_bytes: 0,
                            total_bytes: None,
                        },
                    );
                },
            )
            .await
            .map_err(|e| format!("Signed update install failed: {e}"))?;

        app.restart();
    }

    #[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
    #[serde(rename_all = "camelCase")]
    pub struct PlatformInfo {
        pub os: String,
        pub arch: String,
        pub version: String,
        pub display_server: String,
    }

    pub fn detect_display_server() -> String {
        if let Ok(session) = std::env::var("XDG_SESSION_TYPE") {
            let trimmed = session.trim();
            if !trimmed.is_empty() {
                return trimmed.to_string();
            }
        }
        if std::env::var_os("WAYLAND_DISPLAY").is_some() {
            return "wayland".to_string();
        }
        if std::env::var_os("DISPLAY").is_some() {
            return "x11".to_string();
        }
        #[cfg(target_os = "macos")]
        {
            return "cocoa".to_string();
        }
        #[cfg(target_os = "windows")]
        {
            return "win32".to_string();
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            "headless".to_string()
        }
    }

    #[tauri::command]
    pub fn get_platform_info() -> PlatformInfo {
        PlatformInfo {
            os: std::env::consts::OS.to_string(),
            arch: std::env::consts::ARCH.to_string(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            display_server: detect_display_server(),
        }
    }

    #[tauri::command]
    pub fn get_opened_files(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
    ) -> Result<Vec<OpenedFileEntry>, String> {
        require_main_window(&window)?;
        state.get_opened_files()
    }

    #[tauri::command]
    pub fn read_opened_file(
        window: tauri::WebviewWindow,
        state: tauri::State<'_, DesktopState>,
        path: String,
    ) -> Result<Vec<u8>, String> {
        require_main_window(&window)?;
        state.read_opened_file(&path)
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(has_tauri_context)]
    {
        use tauri::{Emitter, Manager};
        let app = tauri::Builder::default()
            .plugin(tauri_plugin_updater::Builder::new().build())
            .plugin(tauri_plugin_process::init())
            .manage(DesktopState::default())
            .manage(IntegrationState::new())
            .setup(|app| {
                let state = app.state::<DesktopState>();

                // Pin default vault root to app_data_dir/vault
                if let Ok(app_data) = app.path().app_data_dir() {
                    let vault_dir = app_data.join("vault");
                    let _ = fs::create_dir_all(&vault_dir);
                    let _ = state.pin_app_data_vault_root(&vault_dir);
                }

                // Start embedded localhost WS bridge on :47841 with authenticated handoff token,
                // foreground focus callback, and owner-only ~/.sigcurve/desktop-runtime.json discovery file.
                let focus_app = app.handle().clone();
                let on_handoff_focus: HandoffFocusCallback = Arc::new(move || {
                    if let Some(win) = focus_app.get_webview_window("main") {
                        let _ = win.unminimize();
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                });
                let bridge_config = WsBridgeConfig {
                    max_clients: MAX_WS_CLIENTS,
                    handoff_token: generate_handoff_token(),
                    on_handoff_focus: Some(on_handoff_focus),
                    runtime_file_path: try_default_desktop_runtime_path().ok(),
                };
                let handle = tauri::async_runtime::block_on(WsBridgeHandle::start_with_config(
                    DEFAULT_WS_PORT,
                    bridge_config,
                ));
                if let Ok(bridge) = handle {
                    if let Ok(mut guard) = state.ws_bridge.lock() {
                        *guard = Some(bridge);
                    };
                }

                // Allowlist and emit any supported files passed via OS startup args
                let startup_args: Vec<String> = std::env::args().skip(1).collect();
                for entry in register_startup_file_args(&state, &startup_args) {
                    let _ = app.emit("sigcurve:open-file", &entry);
                }

                Ok(())
            })
            .invoke_handler(tauri::generate_handler![
                commands::vault_get_root,
                commands::vault_set_root,
                commands::vault_read_workspace,
                commands::vault_write_workspace,
                commands::vault_read_bytes,
                commands::vault_write_bytes,
                commands::vault_list_files,
                commands::install_agent_configs,
                commands::detect_agent_configs,
                commands::ws_bridge_status,
                commands::ws_bridge_broadcast,
                commands::get_handoff_runtime_info,
                commands::get_ws_bridge_auth_token,
                commands::write_osi_handoff_to_vault,
                commands::get_strict_offline,
                commands::set_strict_offline,
                commands::notion_api_request,
                commands::llm_api_request,
                commands::detect_local_ai_clis,
                commands::run_local_cli_prompt,
                commands::check_latest_release,
                commands::open_release_url,
                commands::install_signed_update,
                commands::get_opened_files,
                commands::read_opened_file,
                commands::save_file_with_dialog,
                commands::get_platform_info,
            ])
            .build(tauri::generate_context!())
            .expect("error while building SigCurve desktop application");

        app.run(|app_handle, event| {
            match event {
                tauri::RunEvent::Exit => {
                    let state = app_handle.state::<DesktopState>();
                    state.shutdown_ws_bridge();
                }
                #[cfg(any(target_os = "macos", target_os = "ios"))]
                tauri::RunEvent::Opened { urls } => {
                    let state = app_handle.state::<DesktopState>();
                    for url in urls {
                        if let Ok(path) = url.to_file_path() {
                            if let Ok(entry) = state.allowlist_opened_file(&path) {
                                let _ = app_handle.emit("sigcurve:open-file", &entry);
                            }
                        }
                    }
                    if let Some(win) = app_handle.get_webview_window("main") {
                        let _ = win.unminimize();
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                }
                _ => {}
            }
        });
    }

    #[cfg(not(has_tauri_context))]
    {
        eprintln!(
            "SigCurve desktop binary compiled without bundled desktop resources; run `npm run build && npm run build:desktop-resources` before launching."
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tauri_conf_enforces_bundle_id_csp_resources_dragdrop_icons_and_file_associations() {
        let raw = include_str!("../tauri.conf.json");
        let conf: serde_json::Value = serde_json::from_str(raw).unwrap();

        assert_eq!(conf["productName"].as_str(), Some("SigCurve"));
        assert_eq!(conf["version"].as_str(), Some(env!("CARGO_PKG_VERSION")));
        assert_eq!(conf["identifier"].as_str(), Some("org.sigcurve.desktop"));

        assert_eq!(
            conf["build"]["beforeBuildCommand"].as_str(),
            Some("npm --prefix ../.. run build && npm --prefix ../.. run build:desktop-resources")
        );
        assert_eq!(
            conf["build"]["frontendDist"].as_str(),
            Some("../../web/dist")
        );

        let expected_csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://127.0.0.1:47841 ws://localhost:47841 http://127.0.0.1:47842 http://localhost:47842 ipc: http://ipc.localhost; img-src 'self' data: blob:; font-src 'self' data:; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none';";
        assert_eq!(conf["app"]["security"]["csp"].as_str(), Some(expected_csp));

        let main_win = &conf["app"]["windows"][0];
        assert_eq!(main_win["label"].as_str(), Some("main"));
        assert_eq!(main_win["dragDropEnabled"].as_bool(), Some(false));

        let resources: Vec<&str> = conf["bundle"]["resources"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        assert_eq!(
            resources,
            vec!["resources/cli/index.mjs", "resources/mcp/index.mjs"]
        );

        let icons: Vec<&str> = conf["bundle"]["icon"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap())
            .collect();
        for required in [
            "icons/32x32.png",
            "icons/128x128.png",
            "icons/128x128@2x.png",
            "icons/icon.png",
            "icons/icon.icns",
            "icons/icon.ico",
        ] {
            assert!(icons.contains(&required), "missing icon {required}");
        }

        assert_eq!(
            conf["bundle"]["macOS"]["minimumSystemVersion"].as_str(),
            Some("11.0")
        );
        assert!(conf["bundle"]["windows"]["nsis"].is_object());
        assert!(conf["bundle"]["windows"]["wix"].is_object());
        assert!(conf["bundle"]["linux"]["deb"]["depends"].is_array());
        assert!(conf["bundle"]["linux"]["rpm"].is_object());
        assert!(conf["bundle"]["linux"]["appimage"].is_object());

        let exts: Vec<&str> = conf["bundle"]["fileAssociations"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|fa| fa["ext"].as_array().unwrap())
            .map(|v| v.as_str().unwrap())
            .collect();
        for required_ext in ["sigcurve", "pzfx", "prism", "csv", "tsv", "xlsx"] {
            assert!(
                exts.contains(&required_ext),
                "missing file association {required_ext}"
            );
        }
        for ext in &exts {
            assert!(
                !ext.contains('.'),
                "file association extension '{ext}' must not contain dots"
            );
        }

        let default_cap: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        assert_eq!(default_cap["windows"], serde_json::json!(["main"]));
    }

    #[test]
    fn strips_windows_verbatim_prefixes_for_policy_comparison() {
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\C:\Windows\System32"),
            r"C:\Windows\System32"
        );
        assert_eq!(strip_windows_verbatim_prefix(r"\\?\C:\"), r"C:\");
        assert_eq!(
            strip_windows_verbatim_prefix(r"\\?\UNC\server\share\vault"),
            r"//server\share\vault"
        );
        assert_eq!(strip_windows_verbatim_prefix("/tmp/vault"), "/tmp/vault");
    }

    #[test]
    fn pinned_vault_root_rejects_forbidden_dirs_and_supports_workspace_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let state = DesktopState::default();

        let mut forbidden_paths: Vec<String> = vec![
            "/",
            "/System",
            "/System/Library",
            "/etc",
            "/usr",
            "/usr/local",
            "/run",
            "/srv",
            "/snap",
            "/Users",
            "/tmp",
            "/private/tmp",
            "/var",
            "/private/var",
            "/var/log",
            "~",
            "~/.ssh",
            "~/.ssh/keys",
            "~/.gnupg",
            "~/.aws",
            "~/.config",
            "~/.config/gcloud",
            "/Windows",
            "C:\\Windows",
            "C:\\Windows\\System32",
            "C:\\Users",
            "C:\\",
            r"\\?\C:\",
            r"\\?\C:\Windows",
            r"\\?\C:\Windows\System32",
            r"\\?\C:\Users",
            "",
        ]
        .into_iter()
        .map(String::from)
        .collect();

        if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
            let home_pb = PathBuf::from(home);
            forbidden_paths.push(home_pb.display().to_string());
            forbidden_paths.push(home_pb.join(".ssh").display().to_string());
            forbidden_paths.push(home_pb.join(".gnupg").display().to_string());
            forbidden_paths.push(home_pb.join(".aws").display().to_string());
            forbidden_paths.push(home_pb.join(".config").display().to_string());
        }

        for forbidden in &forbidden_paths {
            assert!(
                state.set_vault_root(forbidden).is_err(),
                "set_vault_root MUST reject forbidden path '{forbidden}'"
            );
        }

        let missing = dir.path().join("does_not_exist");
        assert!(state.set_vault_root(&missing).is_err());
        let regular_file = dir.path().join("not_a_dir.txt");
        fs::write(&regular_file, b"hello").unwrap();
        assert!(state.set_vault_root(&regular_file).is_err());

        // Accept valid canonical directory and pin it in DesktopState.
        let pinned = state.set_vault_root(dir.path()).unwrap();
        assert_eq!(pinned, state.get_vault_root().unwrap());

        let ws = serde_json::json!({ "name": "IC50 Smoke Test", "schemaVersion": "1.0.0" });
        let written = state.write_workspace("smoke.sigcurve.json", &ws).unwrap();
        assert!(written.ends_with("smoke.sigcurve.json"));

        let loaded = state.read_workspace("smoke.sigcurve.json").unwrap();
        assert_eq!(loaded, ws);

        // Plain .json files must be rejected for workspace read/write.
        assert!(state.write_workspace("plain.json", &ws).is_err());
        assert!(state.read_workspace("plain.json").is_err());

        // Traversal through pinned vault must fail.
        assert!(state.read_workspace("../escape.sigcurve.json").is_err());
        assert!(state.read_workspace("/etc/passwd").is_err());

        // Contained bytes read/write & list_data_files.
        state
            .write_vault_bytes("imports/plate.csv", b"conc,resp\n1,10\n")
            .unwrap();
        assert_eq!(
            state.read_vault_bytes("imports/plate.csv").unwrap(),
            b"conc,resp\n1,10\n"
        );
        let listed = state.list_data_files().unwrap();
        assert_eq!(listed.len(), 2);

        // IPC agent installer must reject custom config_dir and empty targets.
        let install_dir = tempfile::tempdir().unwrap();
        assert!(commands::install_agent_configs_ipc(
            vec![AgentTarget::ClaudeCode],
            Some(install_dir.path().display().to_string()),
            Some(true),
        )
        .is_err());
        assert!(commands::install_agent_configs_ipc(vec![], None, Some(true)).is_err());
    }

    #[test]
    fn window_label_guards_restrict_privileged_commands_to_main() {
        assert!(commands::ensure_main_window_label("main").is_ok());
        assert!(commands::ensure_main_window_label("secondary").is_err());
        assert!(commands::ensure_main_window_label("evil").is_err());
        assert!(commands::ensure_main_window_label("").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn open_pinned_vault_rejects_symlinked_forbidden_directory_and_toctou_swap() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let etc_link = dir.path().join("etc_link");
        symlink("/etc", &etc_link).unwrap();

        let root_link = dir.path().join("root_link");
        symlink("/", &root_link).unwrap();

        assert!(DesktopState::with_vault_root(etc_link.clone()).is_err());
        assert!(DesktopState::with_vault_root(root_link.clone()).is_err());

        let raw_etc_state = DesktopState {
            ws_bridge: Mutex::new(None),
            vault_root: Mutex::new(etc_link),
            allowed_app_data_vault: Mutex::new(None),
            opened_files: Mutex::new(Vec::new()),
            last_export_dir: Mutex::new(None),
        };
        assert!(raw_etc_state.open_pinned_vault(false).is_err());
        assert!(raw_etc_state.open_pinned_vault(true).is_err());
        assert!(raw_etc_state.list_data_files().is_err());

        // TOCTOU swap: valid dir pinned via set_vault_root, then replaced with symlink to /etc.
        let toctou_dir = dir.path().join("vault");
        fs::create_dir(&toctou_dir).unwrap();
        let state = DesktopState::with_vault_root(toctou_dir.clone()).unwrap();
        fs::remove_dir(&toctou_dir).unwrap();
        symlink("/etc", &toctou_dir).unwrap();

        assert!(state.open_pinned_vault(false).is_err());
        assert!(state.open_pinned_vault(true).is_err());
        assert!(state.read_workspace("ws.sigcurve.json").is_err());
    }

    #[test]
    fn opened_files_allowlist_blocks_arbitrary_reads_symlinks_and_oversized_reads() {
        let dir = tempfile::tempdir().unwrap();
        let pzfx_path = dir.path().join("dose_response.pzfx");
        let txt_path = dir.path().join("quantstudio_qpcr.txt");
        let xml_path = dir.path().join("tapestation_run.xml");
        let secret_path = dir.path().join("other.pzfx");
        let unsupported_path = dir.path().join("notes.exe");

        fs::write(&pzfx_path, b"<GraphPadPrismFile/>").unwrap();
        fs::write(&txt_path, b"Well\tTarget\tCT\nA1\tGAPDH\t18.2\n").unwrap();
        fs::write(&xml_path, b"<TapeStation/>").unwrap();
        fs::write(&secret_path, b"UNOPENED_SECRET").unwrap();
        fs::write(&unsupported_path, b"not supported").unwrap();

        assert!(is_supported_sigcurve_file(&txt_path));
        assert!(is_supported_sigcurve_file(&xml_path));
        assert!(!is_supported_sigcurve_file(&unsupported_path));

        let state = DesktopState::default();

        assert!(state
            .read_opened_file(&secret_path.display().to_string())
            .is_err());
        assert!(state.allowlist_opened_file(&unsupported_path).is_err());
        assert!(state.allowlist_opened_file(&txt_path).is_ok());
        assert!(state.allowlist_opened_file(&xml_path).is_ok());

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let spoofed_link = dir.path().join("spoofed.pzfx");
            symlink(&unsupported_path, &spoofed_link).unwrap();
            assert!(
                state.allowlist_opened_file(&spoofed_link).is_err(),
                "symlink to unsupported extension must be rejected after canonicalization"
            );
            assert!(state
                .read_opened_file(&spoofed_link.display().to_string())
                .is_err());
        }

        let state_startup = DesktopState::default();
        let registered = register_startup_file_args(
            &state_startup,
            &[
                "--debug".to_string(),
                unsupported_path.display().to_string(),
                pzfx_path.display().to_string(),
            ],
        );
        assert_eq!(registered.len(), 1);
        assert_eq!(registered[0].name, "dose_response.pzfx");

        let list = state_startup.get_opened_files().unwrap();
        assert_eq!(list.len(), 1);

        let bytes = state_startup.read_opened_file(&list[0].path).unwrap();
        assert_eq!(bytes, b"<GraphPadPrismFile/>");
        assert!(state_startup
            .read_opened_file(&secret_path.display().to_string())
            .is_err());

        // Size limit cap rejects files exceeding max_bytes.
        assert!(state_startup
            .read_opened_file_with_limit(&list[0].path, 4)
            .is_err());
        assert_eq!(
            state_startup
                .read_opened_file_with_limit(&list[0].path, 64)
                .unwrap(),
            b"<GraphPadPrismFile/>"
        );
    }

    #[test]
    fn save_export_helper_remembers_last_dir_and_blocks_symlinks_and_nul_paths() {
        let dir = tempfile::tempdir().unwrap();
        let out_file = dir.path().join("figure1.svg");
        let written = write_export_file_safe(&out_file, b"<svg/>").unwrap();
        assert_eq!(fs::read(&written).unwrap(), b"<svg/>");

        let state = DesktopState::default();
        assert!(state.get_last_export_dir().is_none());
        state.set_last_export_dir(written.parent().unwrap().to_path_buf());
        assert_eq!(
            state.get_last_export_dir().unwrap(),
            written.parent().unwrap()
        );

        assert_eq!(
            sanitize_suggested_filename("../../evil/fig\0ure.svg"),
            "figure.svg"
        );
        assert!(write_export_file_safe(Path::new("/tmp/bad\0name.svg"), b"x").is_err());

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let outside = tempfile::tempdir().unwrap();
            let victim = outside.path().join("victim.svg");
            fs::write(&victim, b"KEEP").unwrap();
            let link_path = dir.path().join("link.svg");
            symlink(&victim, &link_path).unwrap();
            assert!(write_export_file_safe(&link_path, b"PWN").is_err());
            assert_eq!(fs::read(&victim).unwrap(), b"KEEP");
        }
    }

    #[test]
    fn allows_sigcurve_handoff_json_and_exposes_safe_runtime_info_without_token() {
        let dir = tempfile::tempdir().unwrap();
        let handoff_file = dir.path().join("flowcyto-study.sigcurve-handoff.json");
        let plain_json = dir.path().join("random.json");
        fs::write(
            &handoff_file,
            br#"{"protocol":"sigcurve-handoff-v1","sourceApp":"FlowCyto"}"#,
        )
        .unwrap();
        fs::write(&plain_json, b"{}").unwrap();

        assert!(is_supported_sigcurve_file(&handoff_file));
        assert!(is_supported_sigcurve_file(Path::new(
            "/Users/lab/.sigcurve/inbox/FLOWCYTO-01.SIGCURVE-HANDOFF.JSON"
        )));
        assert!(!is_supported_sigcurve_file(&plain_json));

        let state = DesktopState::default();
        let entry = state.allowlist_opened_file(&handoff_file).unwrap();
        assert_eq!(entry.name, "flowcyto-study.sigcurve-handoff.json");
        assert!(state.allowlist_opened_file(&plain_json).is_err());

        let bytes = state.read_opened_file(&entry.path).unwrap();
        assert!(std::str::from_utf8(&bytes)
            .unwrap()
            .contains("sigcurve-handoff-v1"));

        let info = state.get_handoff_runtime_info().unwrap();
        assert!(!info.running);
        assert!(info.ws_url.starts_with("ws://127.0.0.1:"));
        let json = serde_json::to_value(&info).unwrap();
        assert!(json.get("running").is_some());
        assert!(json.get("wsUrl").is_some());
        assert!(json.get("runtimeFilePath").is_some());
        assert!(
            json.get("handoffToken").is_none(),
            "get_handoff_runtime_info must never expose raw handoffToken"
        );
    }

    #[test]
    fn validates_github_release_api_and_sigcurve_release_links_strictly() {
        // GitHub API & Open Science Infra endpoint allowlist
        assert!(validate_github_release_api_url(GITHUB_LATEST_RELEASE_URL).is_ok());
        assert!(validate_github_release_api_url(&build_osi_update_check_url("0.3.0")).is_ok());
        assert!(validate_github_release_api_url(
            "https://api.github.com:443/repos/jameshyojaelee/SigCurve/releases/latest"
        )
        .is_ok());
        for bad_api in [
            "http://api.github.com/repos/jameshyojaelee/SigCurve/releases/latest",
            "https://api.github.com:8443/repos/jameshyojaelee/SigCurve/releases/latest",
            "https://user:pass@api.github.com/repos/jameshyojaelee/SigCurve/releases/latest",
            "https://api.github.com/repos/other/repo/releases/latest",
            "https://openscienceinfra.com/api/updates/other",
            "https://evil.example.com/repos/jameshyojaelee/SigCurve/releases/latest",
            "https://api.github.com.evil.com/repos/jameshyojaelee/SigCurve/releases/latest",
            "",
        ] {
            assert!(
                validate_github_release_api_url(bad_api).is_err(),
                "must reject untrusted release API URL: {bad_api}"
            );
        }

        // Release & download page link allowlist
        assert!(validate_sigcurve_release_link(SIGCURVE_DOWNLOAD_URL).is_ok());
        assert!(validate_sigcurve_release_link(SIGCURVE_RELEASES_URL).is_ok());
        assert!(validate_sigcurve_release_link(
            "https://github.com/jameshyojaelee/SigCurve/releases/tag/v0.3.0"
        )
        .is_ok());
        for bad_link in [
            "http://github.com/jameshyojaelee/SigCurve/releases/tag/v0.3.0",
            "https://github.com/other/SigCurve/releases/tag/v0.3.0",
            "https://github.com.evil.com/jameshyojaelee/SigCurve/releases/tag/v0.3.0",
            "https://evil.example.com/download.dmg",
            "javascript:alert(1)",
            "https://jameshyojaelee.github.io:8443/SigCurve/download/",
            "https://user@jameshyojaelee.github.io/SigCurve/download/",
        ] {
            assert!(
                validate_sigcurve_release_link(bad_link).is_err(),
                "must reject untrusted release link: {bad_link}"
            );
        }
    }

    #[test]
    fn parses_github_release_payload_and_normalizes_semver_tags() {
        assert_eq!(normalize_release_version("v0.2.0").unwrap(), "0.2.0");
        assert_eq!(normalize_release_version("V0.3.1-rc.2+build.9").unwrap(), "0.3.1-rc.2+build.9");
        assert_eq!(normalize_release_version("0.2.1").unwrap(), "0.2.1");

        for invalid in ["", "v0.2", "latest", "v1.2.3-", "v1.2.3+", "v-1.0.0", "0.2.0/evil"] {
            assert!(
                normalize_release_version(invalid).is_err(),
                "must reject invalid semver tag: {invalid}"
            );
        }

        let valid_json = r#"{
            "tag_name": "v0.3.0",
            "html_url": "https://github.com/jameshyojaelee/SigCurve/releases/tag/v0.3.0",
            "published_at": "2026-04-01T12:00:00Z",
            "body": "Added native updater and improved curve fitting."
        }"#;
        let parsed = parse_github_latest_release_json(valid_json).unwrap();
        assert_eq!(parsed.tag_name, "v0.3.0");
        assert_eq!(parsed.version, "0.3.0");
        assert_eq!(
            parsed.html_url,
            "https://github.com/jameshyojaelee/SigCurve/releases/tag/v0.3.0"
        );
        assert_eq!(parsed.download_url, SIGCURVE_DOWNLOAD_URL);
        assert_eq!(parsed.published_at.as_deref(), Some("2026-04-01T12:00:00Z"));
        assert!(parsed.notes.contains("improved curve fitting"));

        // Verify camelCase serialization matches TypeScript DesktopReleaseInfo contract
        let serialized = serde_json::to_value(&parsed).unwrap();
        assert_eq!(serialized["tagName"], "v0.3.0");
        assert_eq!(serialized["version"], "0.3.0");
        assert_eq!(serialized["downloadUrl"], SIGCURVE_DOWNLOAD_URL);
        assert!(serialized.get("htmlUrl").is_some());
        assert!(serialized.get("publishedAt").is_some());

        // Malicious html_url must fall back to canonical SIGCURVE_RELEASES_URL
        let spoofed_json = r#"{
            "tag_name": "v0.3.1",
            "html_url": "https://evil.example.com/phishing",
            "body": ""
        }"#;
        let sanitized = parse_github_latest_release_json(spoofed_json).unwrap();
        assert_eq!(sanitized.html_url, SIGCURVE_RELEASES_URL);

        // Missing or invalid tag_name errors cleanly
        assert!(parse_github_latest_release_json(r#"{"html_url":"https://github.com/jameshyojaelee/SigCurve/releases"}"#).is_err());
        assert!(parse_github_latest_release_json(r#"{"tag_name":"not-semver"}"#).is_err());
    }

    #[tokio::test]
    async fn fetch_latest_release_is_hard_blocked_in_strict_offline_mode() {
        let state = IntegrationState::new();
        state.set_strict_offline(true);
        assert!(state.is_strict_offline());
        let err = fetch_latest_release_checked(&state, GITHUB_LATEST_RELEASE_URL, "0.2.0")
            .await
            .expect_err("strict offline mode must immediately block release checks");
        assert!(
            err.to_ascii_lowercase().contains("strict offline"),
            "expected strict offline error, got: {err}"
        );
    }

    #[test]
    fn local_cli_request_enforces_strict_offline_allowlist_and_size_cap() {
        let state = IntegrationState::new();
        state.set_strict_offline(true);
        assert!(state.is_strict_offline());
        let offline_err = validate_local_cli_request(&state, "claude", "Analyze this table", None, None)
            .expect_err("strict offline mode must block local cloud CLIs");
        assert!(offline_err.to_ascii_lowercase().contains("strict offline"));

        state.set_strict_offline(false);
        let (claude_bin, claude_default_args) =
            validate_local_cli_request(&state, "claude", "hello", None, None).unwrap();
        assert_eq!(claude_bin, "claude");
        assert_eq!(claude_default_args, vec!["-p", "--output-format", "text"]);

        let (_, claude_custom_args) = validate_local_cli_request(
            &state,
            "claude",
            "hello",
            Some("fable"),
            Some("xhigh"),
        )
        .unwrap();
        assert_eq!(
            claude_custom_args,
            vec!["-p", "--output-format", "text", "--model", "fable", "--effort", "xhigh"]
        );

        let (_, claude_mythos_args) = validate_local_cli_request(
            &state,
            "claude",
            "hello",
            Some("claude-mythos-5-2[1m]"),
            Some("high"),
        )
        .unwrap();
        assert_eq!(
            claude_mythos_args,
            vec![
                "-p",
                "--output-format",
                "text",
                "--model",
                "claude-mythos-5-2[1m]",
                "--effort",
                "high"
            ]
        );

        let (_, claude_pinned_args) = validate_local_cli_request(
            &state,
            "claude",
            "hello",
            Some("claude-opus-5-5[1m]"),
            Some("high"),
        )
        .unwrap();
        assert_eq!(
            claude_pinned_args,
            vec![
                "-p",
                "--output-format",
                "text",
                "--model",
                "claude-opus-5-5[1m]",
                "--effort",
                "high"
            ]
        );

        let (codex_bin, codex_default_args) =
            validate_local_cli_request(&state, "codex", "hello", None, None).unwrap();
        assert_eq!(codex_bin, "codex");
        assert_eq!(codex_default_args, vec!["exec", "-"]);

        let (_, codex_custom_args) = validate_local_cli_request(
            &state,
            "codex",
            "hello",
            Some("gpt-5.4"),
            Some("high"),
        )
        .unwrap();
        assert_eq!(
            codex_custom_args,
            vec![
                "exec",
                "--model",
                "gpt-5.4",
                "-c",
                "model_reasoning_effort=\"high\"",
                "-"
            ]
        );

        let (gemini_bin, gemini_args) = validate_local_cli_request(
            &state,
            "gemini",
            "hello",
            Some("gemini-4-neon"),
            None,
        )
        .unwrap();
        assert_eq!(gemini_bin, "gemini");
        assert_eq!(gemini_args, vec!["--model", "gemini-4-neon", "-p", ""]);

        // Gemini CLI does not accept a CLI effort flag, while "default"/empty is treated as None.
        assert!(validate_local_cli_request(&state, "gemini", "hello", None, Some("default")).is_ok());
        assert!(validate_local_cli_request(&state, "gemini", "hello", None, Some("high")).is_err());

        // Injection & allowlist defenses
        assert!(validate_local_cli_request(&state, "sh", "whoami", None, None).is_err());
        assert!(validate_local_cli_request(&state, "claude", "   ", None, None).is_err());
        assert!(validate_local_cli_request(&state, "claude", "hello", Some("--dangerously-skip-permissions"), None).is_err());
        assert!(validate_local_cli_request(&state, "claude", "hello", Some("[1m]"), None).is_err());
        assert!(validate_local_cli_request(&state, "claude", "hello", Some("opus; rm -rf /"), None).is_err());
        assert!(validate_local_cli_request(&state, "claude", "hello", Some("claude-sonnet-5-5$(whoami)"), None).is_err());
        assert!(validate_local_cli_request(&state, "claude", "hello", Some(&"a".repeat(MAX_LOCAL_CLI_MODEL_BYTES + 1)), None).is_err());
        assert!(validate_local_cli_request(&state, "claude", "hello", Some("opus"), Some("minimal")).is_err());
        assert!(validate_local_cli_request(&state, "codex", "hello", Some("gpt-5.4"), Some("turbo")).is_err());
        let huge = "a".repeat(MAX_LOCAL_CLI_PROMPT_BYTES + 1);
        assert!(validate_local_cli_request(&state, "claude", &huge, None, None).is_err());
    }

    #[test]
    fn allows_macos_and_windows_sigcurve_app_data_vault_while_blocking_other_sensitive_dirs() {
        // Canonical macOS and Windows SigCurve app_data_dir/vault paths MUST be allowed.
        let allowed_paths = [
            "~/Library/Application Support/org.sigcurve.desktop/vault",
            "~/Library/Application Support/org.sigcurve.desktop/vault/studies",
            "/Users/alice/Library/Application Support/org.sigcurve.desktop/vault",
            "/Users/alice/Library/Application Support/org.sigcurve.desktop/vault/exp1",
            r"C:\Users\alice\AppData\Roaming\org.sigcurve.desktop\vault",
            r"C:\Users\alice\AppData\Roaming\org.sigcurve.desktop\vault\studies",
            r"C:\Users\alice\AppData\Local\org.sigcurve.desktop\vault",
            r"\\?\C:\Users\alice\AppData\Roaming\org.sigcurve.desktop\vault",
        ];
        for path in allowed_paths {
            assert!(
                !is_forbidden_vault_root_str(path),
                "SigCurve app_data vault path '{path}' MUST be permitted"
            );
        }

        // Arbitrary Library/, AppData/, sibling app dirs, parent app_data_dir without /vault,
        // traversal escapes, and dotfile dirs MUST remain strictly blocked.
        let blocked_paths = [
            "~/Library",
            "~/Library/Keychains",
            "~/Library/Application Support",
            "~/Library/Application Support/org.sigcurve.desktop",
            "~/Library/Application Support/OtherApp/vault",
            "~/Library/Application Support/org.sigcurve.desktop/vault/../../Keychains",
            "/Users/alice/Library/Keychains",
            "/Users/alice/Library/Application Support/Google/Chrome",
            "/Users/alice/Library/Application Support/org.sigcurve.desktop",
            "/Users/alice/Library/Application Support/OtherApp/vault",
            r"C:\Users\alice\AppData",
            r"C:\Users\alice\AppData\Local\Google",
            r"C:\Users\alice\AppData\Local\Google\Chrome",
            r"C:\Users\alice\AppData\Roaming\Microsoft",
            r"C:\Users\alice\AppData\Roaming\org.sigcurve.desktop",
            r"C:\Users\alice\AppData\Roaming\OtherApp\vault",
            r"\\?\C:\Users\alice\AppData\Local\Google",
            r"C:\Users\alice\AppData\Roaming\org.sigcurve.desktop\vault\..\..\Local\Google",
            "~/.ssh",
            "/etc",
        ];
        for path in blocked_paths {
            assert!(
                is_forbidden_vault_root_str(path),
                "sensitive OS/app path '{path}' MUST remain blocked"
            );
        }

        // Verify real filesystem pinning via DesktopState::pin_app_data_vault_root on simulated
        // macOS Library/Application Support/org.sigcurve.desktop/vault directory.
        let root_tmp = tempfile::tempdir().unwrap();
        let sim_app_vault = root_tmp
            .path()
            .join("Library")
            .join("Application Support")
            .join("org.sigcurve.desktop")
            .join("vault");
        fs::create_dir_all(&sim_app_vault).unwrap();

        let state = DesktopState::default();
        let pinned = state.pin_app_data_vault_root(&sim_app_vault).unwrap();
        assert_eq!(pinned, state.get_vault_root().unwrap());

        let ws = serde_json::json!({ "name": "AppData Vault Roundtrip", "schemaVersion": "1.0.0" });
        state.write_workspace("assay.sigcurve.json", &ws).unwrap();
        assert_eq!(state.read_workspace("assay.sigcurve.json").unwrap(), ws);

        // Pinning a non-vault directory or system directory via pin_app_data_vault_root must fail.
        let non_vault_dir = root_tmp.path().join("Library").join("Keychains");
        fs::create_dir_all(&non_vault_dir).unwrap();
        assert!(state.pin_app_data_vault_root(&non_vault_dir).is_err());

        // Switching back to the pinned app_data vault via set_vault_root succeeds,
        // while arbitrary Library/Keychains fails.
        assert!(state.set_vault_root(&sim_app_vault).is_ok());
        assert!(state.set_vault_root("/Users/alice/Library/Keychains").is_err());
        assert!(state
            .set_vault_root(r"C:\Users\alice\AppData\Local\Google")
            .is_err());
    }

    #[test]
    fn open_release_url_enforces_strict_offline_mode() {
        let state = IntegrationState::new();
        state.set_strict_offline(true);
        assert!(state.is_strict_offline());

        let err = validate_open_release_url(&state, SIGCURVE_RELEASES_URL)
            .expect_err("strict offline mode MUST block opening external release URLs");
        assert!(
            err.to_ascii_lowercase().contains("strict offline"),
            "expected strict offline error, got: {err}"
        );
        assert!(validate_open_release_url(&state, SIGCURVE_DOWNLOAD_URL).is_err());

        state.set_strict_offline(false);
        assert!(validate_open_release_url(&state, SIGCURVE_RELEASES_URL).is_ok());
        assert!(validate_open_release_url(&state, SIGCURVE_DOWNLOAD_URL).is_ok());
        assert!(
            validate_open_release_url(&state, "https://evil.example/phishing").is_err(),
            "untrusted release link must remain blocked when online"
        );
    }

    #[cfg(unix)]
    #[test]
    fn local_cli_runner_handles_128kb_prompt_without_deadlock_caps_output_and_enforces_timeout() {
        use std::time::{Duration, Instant};

        // 1. 128 KB prompt echoed back via `cat` MUST complete without OS pipe buffer deadlock.
        let large_prompt = "X".repeat(MAX_LOCAL_CLI_PROMPT_BYTES);
        let echo_res = run_cli_process_with_limits(
            Path::new("/bin/cat"),
            "cat",
            &[],
            "claude".to_string(),
            large_prompt.clone(),
            Duration::from_secs(5),
            MAX_LOCAL_CLI_OUTPUT_BYTES,
        )
        .expect("128 KB prompt must round-trip without deadlocking");
        assert!(echo_res.ok);
        assert_eq!(echo_res.exit_code, Some(0));
        assert_eq!(echo_res.stdout.len(), MAX_LOCAL_CLI_PROMPT_BYTES);

        // 2. Child that emits > max_output_bytes on stdout & stderr MUST have output strictly capped.
        let cap: usize = 2048;
        let capped_res = run_cli_process_with_limits(
            Path::new("/bin/sh"),
            "sh",
            &[
                "-c",
                "head -c 65536 /dev/zero | tr '\\0' 'A'; head -c 65536 /dev/zero | tr '\\0' 'E' >&2",
            ],
            "claude".to_string(),
            "small".to_string(),
            Duration::from_secs(5),
            cap,
        )
        .expect("bounded stream reader must succeed on large output");
        assert!(capped_res.ok);
        assert!(
            capped_res.stdout.contains("[output truncated at limit]"),
            "oversized stdout must be marked truncated"
        );
        assert!(
            capped_res.stdout.len() <= cap + 64,
            "stdout must stay bounded near cap, got {}",
            capped_res.stdout.len()
        );
        assert!(
            capped_res.stderr.contains("[output truncated at limit]"),
            "oversized stderr must be marked truncated"
        );
        assert!(
            capped_res.stderr.len() <= cap + 64,
            "stderr must stay bounded near cap, got {}",
            capped_res.stderr.len()
        );

        // 3. Child that NEVER drains a 128 KB stdin pipe (sleeping instead) MUST NOT deadlock
        //    or bypass the timeout; watchdog must kill it promptly.
        let start = Instant::now();
        let timeout_err = run_cli_process_with_limits(
            Path::new("/bin/sh"),
            "sh",
            &["-c", "sleep 30"],
            "gemini".to_string(),
            large_prompt,
            Duration::from_millis(300),
            MAX_LOCAL_CLI_OUTPUT_BYTES,
        )
        .expect_err("stalled child ignoring 128 KB stdin MUST time out and be killed");
        let elapsed = start.elapsed();
        assert!(
            timeout_err.contains("timed out"),
            "expected timeout error, got: {timeout_err}"
        );
        assert!(
            elapsed < Duration::from_secs(3),
            "timeout watchdog must kill child promptly (took {:?})",
            elapsed
        );
    }

    #[test]
    fn write_osi_handoff_v2_creates_atomic_envelope_without_absolute_paths_and_validates_inputs() {
        use base64::Engine as _;

        // Standard FIPS 180-4 SHA-256 test vector
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(format_unix_secs_iso8601(0), "1970-01-01T00:00:00Z");

        let tmp = tempfile::tempdir().unwrap();
        let svg_bytes = b"<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"10\" height=\"10\"/>";
        let input = DesktopVaultHandoffInput {
            to_app: "figsmith".to_string(),
            payload_contract: "osi.panel.svg/1".to_string(),
            mime_type: "image/svg+xml".to_string(),
            label: "Figure 1 Panel A".to_string(),
            file_name: "panel.svg".to_string(),
            bytes_base64: base64::engine::general_purpose::STANDARD.encode(svg_bytes),
            palette_id: Some("okabe_ito".to_string()),
            width_mm: Some(89.0),
            height_mm: Some(65.0),
            raw_input_sha256s: Vec::new(),
        };

        let out = write_osi_handoff_v2_to_dir(tmp.path(), &input).expect("valid handoff succeeds");
        assert_eq!(out.raw_sha256, sha256_hex(svg_bytes));
        assert!(Path::new(&out.envelope_path).is_file());
        assert!(Path::new(&out.payload_path).is_file());
        assert_eq!(fs::read(&out.payload_path).unwrap(), svg_bytes);

        let env_text = fs::read_to_string(&out.envelope_path).unwrap();
        // Zero absolute host paths may leak into envelope.json
        assert!(!env_text.contains(&tmp.path().display().to_string()));
        let env_json: serde_json::Value = serde_json::from_str(&env_text).unwrap();
        assert_eq!(env_json["schemaVersion"], "osi-handoff-v2");
        assert_eq!(env_json["fromApp"], "sigcurve");
        assert_eq!(env_json["toApp"], "figsmith");
        assert_eq!(env_json["payloadContract"], "osi.panel.svg/1");
        assert_eq!(env_json["fileName"], "panel.svg");
        assert_eq!(env_json["rawSha256"], out.raw_sha256);
        assert_eq!(env_json["styleContract"]["paletteId"], "okabe-ito");
        assert!(env_json["createdAtIso"]
            .as_str()
            .unwrap()
            .ends_with('Z'));

        // No stray .partial-* staging dirs remain
        let handoff_entries: Vec<String> = fs::read_dir(tmp.path().join("Handoff"))
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(handoff_entries.len(), 1);
        assert!(!handoff_entries[0].starts_with(".partial-"));

        // Invalid slug, contract, and traversal filename are rejected
        assert!(write_osi_handoff_v2_to_dir(
            tmp.path(),
            &DesktopVaultHandoffInput {
                to_app: "../evil".to_string(),
                ..input.clone()
            },
        )
        .is_err());
        assert!(write_osi_handoff_v2_to_dir(
            tmp.path(),
            &DesktopVaultHandoffInput {
                payload_contract: "osi.unknown/9".to_string(),
                ..input.clone()
            },
        )
        .is_err());
        assert!(write_osi_handoff_v2_to_dir(
            tmp.path(),
            &DesktopVaultHandoffInput {
                file_name: "../escape.svg".to_string(),
                ..input.clone()
            },
        )
        .is_err());
        assert!(write_osi_handoff_v2_to_dir(
            tmp.path(),
            &DesktopVaultHandoffInput {
                file_name: "envelope.json".to_string(),
                ..input.clone()
            },
        )
        .is_err());

        // Loop 9: Verify UUIDv7 artifactId, cleanSha256, absence of provenance.appVersion,
        // RFC 8785 JCS compact single-line envelope, receipts/ dir, and SVG firewall / leading-dot rejections
        assert!(!env_text.contains('\n'), "envelope.json must be compact RFC 8785 JCS");
        let art_id = env_json["artifactId"].as_str().unwrap();
        assert_eq!(art_id.len(), 36);
        assert_eq!(&art_id[14..15], "7", "artifactId must be UUIDv7");
        assert!(env_json["cleanSha256"].as_str().unwrap().len() == 64);
        assert!(env_json["provenance"].get("appVersion").is_none());
        assert!(Path::new(&out.envelope_path)
            .parent()
            .unwrap()
            .join("receipts")
            .is_dir());

        // Reject leading/trailing dot, trailing space, colon, NFD, and active/unsupported SVG firewall vectors
        for bad_name in [
            ".hidden.svg",
            "panel.",
            "panel.svg.",
            "panel.svg ",
            " panel.svg",
            "cafe\u{0301}.svg",
            "bad:name.svg",
            "HANDOFF.JSON",
        ] {
            assert!(
                write_osi_handoff_v2_to_dir(
                    tmp.path(),
                    &DesktopVaultHandoffInput {
                        file_name: bad_name.to_string(),
                        ..input.clone()
                    },
                )
                .is_err(),
                "expected bad fileName '{bad_name}' to be rejected"
            );
        }

        // Reject NFD and C1 control in label
        for bad_label in ["Cafe\u{0301} Panel", "Figure\u{0085}1"] {
            assert!(
                write_osi_handoff_v2_to_dir(
                    tmp.path(),
                    &DesktopVaultHandoffInput {
                        label: bad_label.to_string(),
                        ..input.clone()
                    },
                )
                .is_err(),
                "expected bad label to be rejected"
            );
        }

        // Verify exact osi-core::svg_firewall::sanitize_svg cleanSha256 parity on real multi-element SVG
        // with <title>, <style>, class, self-closing <rect .../>, whitespace/newlines, and missing xmlns:xlink
        let real_svg = br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50">
  <title>Dose Response</title>
  <style>.bg { fill: #ffffff; }</style>
  <rect class="bg" x="0" y="0" width="100" height="50"/>
</svg>"#;
        let expected_canonical_clean = concat!(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\" viewBox=\"0 0 100 50\">",
            "<rect x=\"0\" y=\"0\" width=\"100\" height=\"50\" style=\"fill: #ffffff\"></rect>",
            "</svg>"
        );
        let real_out = write_osi_handoff_v2_to_dir(
            tmp.path(),
            &DesktopVaultHandoffInput {
                bytes_base64: base64::engine::general_purpose::STANDARD.encode(real_svg),
                ..input.clone()
            },
        )
        .expect("real multi-element SVG handoff succeeds");
        let real_env: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&real_out.envelope_path).unwrap()).unwrap();
        assert_eq!(
            real_env["cleanSha256"].as_str().unwrap(),
            sha256_hex(expected_canonical_clean.as_bytes()),
            "cleanSha256 must match osi-core::svg_firewall::sanitize_svg byte-for-byte"
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let env_mode =
                fs::metadata(&real_out.envelope_path).unwrap().permissions().mode() & 0o777;
            let pay_mode =
                fs::metadata(&real_out.payload_path).unwrap().permissions().mode() & 0o777;
            let dir_mode = fs::metadata(Path::new(&real_out.envelope_path).parent().unwrap())
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(env_mode, 0o600, "envelope.json must be 0600");
            assert_eq!(pay_mode, 0o600, "payload file must be 0600");
            assert_eq!(dir_mode, 0o700, "handoff directory must be 0700");
        }

        // Reject all firewall bypass vectors (<script>, <filter>, <switch>, <mask>, <animate>,
        // external <use href>, <?xml-stylesheet?>, &#x00;/&#00;, java&#x09;script:, <svg/onload=...>)
        let bad_svgs: &[&[u8]] = &[
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><filter id=\"f\"/></svg>",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><switch><g/></switch></svg>",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><mask id=\"m\"/></svg>",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><rect width=\"10\" height=\"10\"><animate attributeName=\"x\" to=\"5\"/></rect></svg>",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><use href=\"http://evil.example/x.svg#a\"/></svg>",
            b"<?xml-stylesheet type=\"text/xsl\" href=\"evil.xsl\"?><svg xmlns=\"http://www.w3.org/2000/svg\"/>",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><text>&#x00;</text></svg>",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><text>&#00;</text></svg>",
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"><a href=\"java&#x09;script:alert(1)\"><rect width=\"1\" height=\"1\"/></a></svg>",
            b"<svg/onload=\"alert(1)\" xmlns=\"http://www.w3.org/2000/svg\"/>",
        ];
        for bad_svg in bad_svgs {
            assert!(
                write_osi_handoff_v2_to_dir(
                    tmp.path(),
                    &DesktopVaultHandoffInput {
                        bytes_base64: base64::engine::general_purpose::STANDARD.encode(bad_svg),
                        ..input.clone()
                    },
                )
                .is_err(),
                "expected malicious/lossy SVG to be rejected: {}",
                String::from_utf8_lossy(bad_svg)
            );
        }
    }

    #[test]
    fn loop9_runtime_dir_0700_non_symlink_and_installer_jsonc_inline_toml() {
        let tmp = tempfile::tempdir().unwrap();
        let rt_dir = tmp.path().join(".sigcurve");
        let rt_file = rt_dir.join("desktop-runtime.json");
        let info = ws_bridge::DesktopRuntimeFile {
            version: "0.3.2".to_string(),
            pid: 12345,
            ws_url: "ws://127.0.0.1:47841".to_string(),
            handoff_token: "a".repeat(64),
        };
        ws_bridge::write_desktop_runtime_file(&rt_file, &info).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::{symlink, PermissionsExt};
            let dir_mode = fs::metadata(&rt_dir).unwrap().permissions().mode() & 0o777;
            let file_mode = fs::metadata(&rt_file).unwrap().permissions().mode() & 0o777;
            assert_eq!(dir_mode, 0o700);
            assert_eq!(file_mode, 0o600);

            let outside = tempfile::tempdir().unwrap();
            let sym_dir = tmp.path().join(".sigcurve-sym");
            symlink(outside.path(), &sym_dir).unwrap();
            assert!(
                ws_bridge::write_desktop_runtime_file(&sym_dir.join("desktop-runtime.json"), &info)
                    .is_err()
            );
        }

        // JSONC comments + trailing commas + top-level inline mcp_servers promotion + workspace root guard
        let jsonc = "// comment\n{\n  \"servers\": { \"old\": { \"url\": \"http://127.0.0.1:9/mcp\", }, },\n}";
        let merged_vs = agent_installer::merge_vscode_mcp_config(Some(jsonc), "mcp.json").unwrap();
        let parsed_vs: serde_json::Value = serde_json::from_str(&merged_vs).unwrap();
        assert_eq!(parsed_vs["servers"]["old"]["url"], "http://127.0.0.1:9/mcp");
        assert!(parsed_vs["servers"]["sigcurve"]["args"][0] == "--workspace-root");

        let inline_toml = "mcp_servers = { other = { command = \"other-bin\" } }\n";
        let merged_toml =
            agent_installer::merge_toml_codex_config(Some(inline_toml), "config.toml").unwrap();
        assert!(merged_toml.contains("other-bin"));
        assert!(merged_toml.contains("--workspace-root"));

        assert!(agent_installer::validate_installer_workspace_root(Some(Path::new("/"))).is_err());
        assert!(
            agent_installer::validate_installer_workspace_root(Some(Path::new("/etc"))).is_err()
        );
    }

    #[test]
    fn loop11_osi_handoff_allowlist_and_palette_dimension_validation() {
        // P0-SC-11-2: OS file-open allowlist accepts .osi-handoff.json, .osi-table.json, .table.json
        assert!(is_supported_sigcurve_file(Path::new(
            "/vault/flowcyto-v2.osi-handoff.json"
        )));
        assert!(is_supported_sigcurve_file(Path::new(
            "/vault/gated-populations.osi-table.json"
        )));
        assert!(is_supported_sigcurve_file(Path::new(
            "/vault/measurements.table.json"
        )));
        assert!(!is_supported_sigcurve_file(Path::new("/vault/random.json")));

        // P2-SC-11-8: palette_id rejects C0/C1 control chars, NFD, >64 chars, and non-slug chars;
        // width_mm/height_mm are validated and persisted in bridge-meta.json (without violating envelope.json)
        let tmp = tempfile::tempdir().unwrap();
        let svg_bytes = b"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 60\"><rect width=\"100\" height=\"60\" fill=\"#ffffff\"/></svg>";
        let base_input = DesktopVaultHandoffInput {
            to_app: "figsmith".to_string(),
            payload_contract: "osi.panel.svg/1".to_string(),
            mime_type: "image/svg+xml".to_string(),
            label: "Loop 11 Panel".to_string(),
            file_name: "panel.svg".to_string(),
            bytes_base64: base64::engine::general_purpose::STANDARD.encode(svg_bytes),
            palette_id: Some("okabe-ito".to_string()),
            width_mm: Some(86.0),
            height_mm: Some(65.0),
            raw_input_sha256s: vec!["A".repeat(64), "a".repeat(64), "b".repeat(64)],
        };

        let out = write_osi_handoff_v2_to_dir(tmp.path(), &base_input)
            .expect("valid Loop 11 handoff succeeds");
        let handoff_dir = Path::new(&out.envelope_path).parent().unwrap();
        // Loop 13 (P2-SC-14-4): Top-level Handoff/<uuid>/ MUST contain strictly 3 entries
        // (envelope.json, payload/, receipts/); bridge-meta.json lives under receipts/.
        let mut top_entries: Vec<String> = fs::read_dir(handoff_dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        top_entries.sort();
        assert_eq!(top_entries, vec!["envelope.json", "payload", "receipts"]);
        assert!(!handoff_dir.join("bridge-meta.json").exists());

        let bridge_meta_path = handoff_dir.join("receipts").join("bridge-meta.json");
        assert!(
            bridge_meta_path.is_file(),
            "receipts/bridge-meta.json persists widthMm/heightMm"
        );
        let bridge_meta: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&bridge_meta_path).unwrap()).unwrap();
        assert_eq!(bridge_meta["widthMm"], 86.0);
        assert_eq!(bridge_meta["heightMm"], 65.0);

        let env_json: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(&out.envelope_path).unwrap()).unwrap();
        assert!(env_json.get("widthMm").is_none());
        assert!(env_json.get("heightMm").is_none());
        // Loop 13 (P1-SC-13-4): Upstream rawInputSha256s forwarded, lowercased, and deduplicated
        assert_eq!(
            env_json["provenance"]["rawInputSha256s"],
            serde_json::json!(["a".repeat(64), "b".repeat(64)])
        );

        // Invalid raw_input_sha256s must be rejected
        for bad_sha in [
            "not-a-sha".to_string(),
            "a".repeat(63),
            "g".repeat(64),
        ] {
            assert!(
                write_osi_handoff_v2_to_dir(
                    tmp.path(),
                    &DesktopVaultHandoffInput {
                        raw_input_sha256s: vec![bad_sha.clone()],
                        ..base_input.clone()
                    },
                )
                .is_err(),
                "expected invalid raw_input_sha256s to be rejected: {bad_sha:?}"
            );
        }

        for bad_palette in [
            "okabe\nito".to_string(),
            "okabe\u{0085}ito".to_string(),
            "cafe\u{0301}".to_string(),
            "a".repeat(65),
            "bad/palette".to_string(),
            "".to_string(),
            " okabe-ito".to_string(),
        ] {
            assert!(
                write_osi_handoff_v2_to_dir(
                    tmp.path(),
                    &DesktopVaultHandoffInput {
                        palette_id: Some(bad_palette.clone()),
                        ..base_input.clone()
                    },
                )
                .is_err(),
                "expected invalid palette_id to be rejected: {bad_palette:?}"
            );
        }

        for bad_dim in [0.0, -10.0, f64::NAN, f64::INFINITY] {
            assert!(write_osi_handoff_v2_to_dir(
                tmp.path(),
                &DesktopVaultHandoffInput {
                    width_mm: Some(bad_dim),
                    ..base_input.clone()
                },
            )
            .is_err());
            assert!(write_osi_handoff_v2_to_dir(
                tmp.path(),
                &DesktopVaultHandoffInput {
                    height_mm: Some(bad_dim),
                    ..base_input.clone()
                },
            )
            .is_err());
        }
    }

    #[cfg(unix)]
    #[test]
    fn claude_stream_json_emits_live_events_and_redacts_secrets() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let mock = dir.path().join("mock-claude.sh");
        fs::write(
            &mock,
            r#"#!/bin/sh
echo '{"type":"system","subtype":"init"}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"checking curve"}}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Fit 4PL complete. "}}}'
echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Never leak sk-ant-secretvalue123456"}}}'
echo '{"type":"result","subtype":"success","is_error":false,"result":"Fit 4PL complete. Never leak sk-ant-secretvalue123456"}'
"#,
        )
        .unwrap();
        fs::set_permissions(&mock, fs::Permissions::from_mode(0o755)).unwrap();

        let captured = Arc::new(Mutex::new(Vec::<LocalCliStreamEvent>::new()));
        let sink = Arc::clone(&captured);
        let res = run_cli_process_with_limits_streaming(
            &mock,
            "claude",
            &[],
            "claude".to_string(),
            "Fit 4PL".to_string(),
            std::time::Duration::from_secs(5),
            MAX_LOCAL_CLI_OUTPUT_BYTES,
            Some("sc-req-1"),
            Some(Arc::new(move |ev| {
                sink.lock().unwrap().push(ev);
            })),
        )
        .unwrap();

        assert!(res.ok);
        assert!(res.stdout.contains("Fit 4PL complete."));
        assert!(!res.stdout.contains("sk-ant-secretvalue123456"));
        assert!(!res.stdout.contains("stream_event"));

        let events = captured.lock().unwrap();
        assert!(events.iter().all(|e| e.request_id == "sc-req-1"));
        assert!(events.iter().any(|e| e.kind == "status" && e.phase.as_deref() == Some("Thinking…")));
        assert!(events.iter().any(|e| e.kind == "status" && e.phase.as_deref() == Some("Reasoning…")));
        assert!(events.iter().any(|e| e.kind == "delta" && e.text.as_deref() == Some("Fit 4PL complete. ")));
        assert!(events.iter().all(|e| !e.text.as_deref().unwrap_or("").contains("sk-ant-secretvalue123456")));
        assert_eq!(events.last().map(|e| e.kind.as_str()), Some("done"));
    }
}
