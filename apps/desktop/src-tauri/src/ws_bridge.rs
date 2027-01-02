use futures_util::{SinkExt, StreamExt};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::{HashMap, VecDeque};
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::AsyncWriteExt;
use tokio::net::TcpListener;
use tokio::sync::{broadcast, watch, OwnedSemaphorePermit, Semaphore};
use tokio_tungstenite::accept_hdr_async_with_config;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;

pub const DEFAULT_WS_HOST: &str = "127.0.0.1";
pub const DEFAULT_WS_PORT: u16 = 47841;
pub const OSI_LIVE_V2_PROTOCOL: &str = "osi-live-v2";
pub const OSI_LIVE_V2_SIGCURVE_PORT: u16 = 47841;
pub const OSI_LIVE_V2_PIXELGY_PORT: u16 = 47851;
pub const OSI_LIVE_V2_APPS: [&str; 6] = [
    "pixelogy",
    "flowcyto",
    "pstash",
    "figsmith",
    "sigcurve",
    "openscienceinfra-ios",
];
pub const MIN_OSI_HMAC_SECRET_BYTES: usize = 16;
pub const DEFAULT_OSI_MAX_AGE_MS: i64 = 5 * 60 * 1000;
pub const DEFAULT_OSI_MAX_FUTURE_SKEW_MS: i64 = 30 * 1000;
pub const DEFAULT_OSI_REPLAY_CACHE_MAX: usize = 10_000;
pub const MAX_WS_PAYLOAD_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_WS_CLIENTS: usize = 16;
pub const MAX_PRE_HANDSHAKE_CONNS: usize = 32;
pub const WS_BROADCAST_CAPACITY: usize = 32;
pub const WS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(2);
pub const WS_WRITE_TIMEOUT: Duration = Duration::from_secs(10);
pub const WS_READ_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

static RUNTIME_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

pub type HandoffFocusCallback = Arc<dyn Fn() + Send + Sync + 'static>;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopRuntimeFile {
    pub version: String,
    pub pid: u32,
    pub ws_url: String,
    pub handoff_token: String,
}

#[derive(Clone)]
pub struct WsBridgeConfig {
    pub max_clients: usize,
    pub handoff_token: String,
    pub on_handoff_focus: Option<HandoffFocusCallback>,
    pub runtime_file_path: Option<PathBuf>,
}

impl Default for WsBridgeConfig {
    fn default() -> Self {
        Self {
            max_clients: MAX_WS_CLIENTS,
            handoff_token: generate_handoff_token(),
            on_handoff_focus: None,
            runtime_file_path: None,
        }
    }
}

/// Generates a cryptographically random 32-byte (64 lowercase hex characters) handoff token
/// using the operating system's CSPRNG across Unix and Windows (`getrandom`).
pub fn generate_handoff_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes)
        .expect("OS CSPRNG unavailable while generating WebSocket handoff token");

    let mut hex = String::with_capacity(64);
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

/// Constant-time byte slice comparison to prevent timing side-channels when verifying handoff tokens.
pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff: u8 = 0;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    std::hint::black_box(diff) == 0
}

// ===========================================================================
// Pure-Rust `osi-live-v2` Loopback Validation, JCS Canonical JSON,
// HMAC-SHA256 Signing/Verification & Replay Cache (MIT/Apache-2.0, zero GPL)
// ===========================================================================

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OsiLiveV2VerifyError {
    pub code: &'static str,
    pub message: String,
}

impl OsiLiveV2VerifyError {
    fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct VerifiedOsiLiveV2Envelope {
    pub envelope: serde_json::Value,
    pub envelope_id: String,
    pub source_app: String,
    pub target_app: String,
    pub message_type: String,
    pub nonce: String,
}

/// Strictly validates that a URL targets ONLY a local loopback endpoint
/// (`127.0.0.1`, `localhost`, or `[::1]`) over `ws:`, `wss:`, `http:`, or `https:`.
pub fn is_loopback_osi_url(raw_url: &str) -> bool {
    if raw_url.is_empty()
        || raw_url.len() > 2048
        || raw_url
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
    {
        return false;
    }

    let Some(scheme_end) = raw_url.find("://") else {
        return false;
    };
    let scheme = raw_url[..scheme_end].to_ascii_lowercase();
    if !matches!(scheme.as_str(), "ws" | "wss" | "http" | "https") {
        return false;
    }

    let after_scheme = &raw_url[scheme_end + 3..];
    let authority_end = after_scheme
        .find(|c| matches!(c, '/' | '?' | '#'))
        .unwrap_or(after_scheme.len());
    let authority = &after_scheme[..authority_end];
    if authority.is_empty() || authority.contains('@') || authority.contains('\\') {
        return false;
    }

    let (raw_host, raw_port) = if authority.starts_with('[') {
        let Some(close_bracket) = authority.find(']') else {
            return false;
        };
        let host = &authority[..=close_bracket];
        let rest = &authority[close_bracket + 1..];
        if rest.is_empty() {
            (host, None)
        } else if let Some(port) = rest.strip_prefix(':') {
            (host, Some(port))
        } else {
            return false;
        }
    } else if let Some(colon) = authority.find(':') {
        if authority[colon + 1..].contains(':') {
            return false;
        }
        (&authority[..colon], Some(&authority[colon + 1..]))
    } else {
        (authority, None)
    };

    let host_lower = raw_host.to_ascii_lowercase();
    if !matches!(host_lower.as_str(), "127.0.0.1" | "localhost" | "[::1]") {
        return false;
    }

    if let Some(port_str) = raw_port {
        if port_str.is_empty()
            || port_str.len() > 5
            || !port_str.bytes().all(|b| b.is_ascii_digit())
        {
            return false;
        }
        let Ok(port_num) = port_str.parse::<u32>() else {
            return false;
        };
        if !(1..=65535).contains(&port_num) {
            return false;
        }
    }

    url::Url::parse(raw_url).is_ok()
}

fn decode_hex_32(hex: &str) -> Option<[u8; 32]> {
    if hex.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    let bytes = hex.as_bytes();
    for i in 0..32 {
        let hi = match bytes[i * 2] {
            b'0'..=b'9' => bytes[i * 2] - b'0',
            b'a'..=b'f' => bytes[i * 2] - b'a' + 10,
            _ => return None,
        };
        let lo = match bytes[i * 2 + 1] {
            b'0'..=b'9' => bytes[i * 2 + 1] - b'0',
            b'a'..=b'f' => bytes[i * 2 + 1] - b'a' + 10,
            _ => return None,
        };
        out[i] = (hi << 4) | lo;
    }
    Some(out)
}

fn encode_hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn format_jcs_f64(f: f64) -> Result<String, OsiLiveV2VerifyError> {
    if !f.is_finite() {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "RFC 8785 canonical JSON forbids NaN and Infinity.",
        ));
    }
    if f == 0.0 {
        return Ok("0".to_string());
    }
    // Match ECMAScript `JSON.stringify` / RFC 8785: exact integer floats serialize without `.0`.
    if f.fract() == 0.0 && f.abs() < 9_007_199_254_740_992.0 {
        return Ok(format!("{}", f as i64));
    }
    let s = serde_json::to_string(&f).map_err(|e| {
        OsiLiveV2VerifyError::new("OSI_INVALID_ENVELOPE", format!("Invalid float: {e}"))
    })?;
    Ok(s.strip_suffix(".0").unwrap_or(&s).to_string())
}

/// Deterministic RFC 8785 (JCS) canonical JSON serialization matching Pixelogy & SigCurve TS
/// `canonicalJson` byte-for-byte (UTF-16 code-unit sorted keys, `-0 -> 0`, integer floats without `.0`).
pub fn canonical_json_jcs(value: &serde_json::Value) -> Result<String, OsiLiveV2VerifyError> {
    match value {
        serde_json::Value::Null => Ok("null".to_string()),
        serde_json::Value::Bool(b) => Ok(if *b { "true" } else { "false" }.to_string()),
        serde_json::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                Ok(i.to_string())
            } else if let Some(u) = n.as_u64() {
                Ok(u.to_string())
            } else if let Some(f) = n.as_f64() {
                format_jcs_f64(f)
            } else {
                Err(OsiLiveV2VerifyError::new(
                    "OSI_INVALID_ENVELOPE",
                    "Unsupported JSON number representation.",
                ))
            }
        }
        serde_json::Value::String(s) => serde_json::to_string(s).map_err(|e| {
            OsiLiveV2VerifyError::new("OSI_INVALID_ENVELOPE", format!("Invalid string: {e}"))
        }),
        serde_json::Value::Array(items) => {
            let mut out = String::from("[");
            for (idx, item) in items.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                out.push_str(&canonical_json_jcs(item)?);
            }
            out.push(']');
            Ok(out)
        }
        serde_json::Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            let mut out = String::from("{");
            for (idx, key) in keys.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                let escaped_key = serde_json::to_string(key).map_err(|e| {
                    OsiLiveV2VerifyError::new("OSI_INVALID_ENVELOPE", format!("Invalid key: {e}"))
                })?;
                out.push_str(&escaped_key);
                out.push(':');
                out.push_str(&canonical_json_jcs(&map[*key])?);
            }
            out.push('}');
            Ok(out)
        }
    }
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn is_leap_year(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
}

/// Parses an RFC 3339 / ISO-8601 timestamp with timezone offset (`Z` or `±HH:MM`) into UTC epoch ms.
pub fn parse_rfc3339_to_epoch_ms(iso: &str) -> Option<i64> {
    let bytes = iso.as_bytes();
    if bytes.len() < 20 {
        return None;
    }
    if bytes[4] != b'-' || bytes[7] != b'-' || !(bytes[10] == b'T' || bytes[10] == b't') {
        return None;
    }
    if bytes[13] != b':' || bytes[16] != b':' {
        return None;
    }
    let year: i64 = iso[0..4].parse().ok()?;
    let month: i64 = iso[5..7].parse().ok()?;
    let day: i64 = iso[8..10].parse().ok()?;
    let hour: i64 = iso[11..13].parse().ok()?;
    let minute: i64 = iso[14..16].parse().ok()?;
    let second: i64 = iso[17..19].parse().ok()?;

    if !(1..=12).contains(&month)
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&minute)
        || !(0..=59).contains(&second)
    {
        return None;
    }
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => return None,
    };
    if !(1..=max_day).contains(&day) {
        return None;
    }

    let mut idx = 19;
    let mut millis: i64 = 0;
    if idx < bytes.len() && bytes[idx] == b'.' {
        idx += 1;
        let frac_start = idx;
        while idx < bytes.len() && bytes[idx].is_ascii_digit() {
            idx += 1;
        }
        let frac_len = idx - frac_start;
        if frac_len == 0 {
            return None;
        }
        let frac_str = &iso[frac_start..idx];
        let mut scale = 100i64;
        for ch in frac_str.bytes().take(3) {
            millis += i64::from(ch - b'0') * scale;
            scale /= 10;
        }
    }

    let tz = &iso[idx..];
    let offset_secs: i64 = if tz == "Z" || tz == "z" {
        0
    } else if tz.len() == 6 && (tz.starts_with('+') || tz.starts_with('-')) && tz.as_bytes()[3] == b':' {
        let sign: i64 = if tz.starts_with('+') { 1 } else { -1 };
        let off_h: i64 = tz[1..3].parse().ok()?;
        let off_m: i64 = tz[4..6].parse().ok()?;
        if !(0..=23).contains(&off_h) || !(0..=59).contains(&off_m) {
            return None;
        }
        sign * (off_h * 3600 + off_m * 60)
    } else {
        return None;
    };

    let days = days_from_civil(year, month, day);
    let secs = days * 86_400 + hour * 3_600 + minute * 60 + second - offset_secs;
    secs.checked_mul(1000)?.checked_add(millis)
}

fn current_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn is_valid_osi_nonce(nonce: &str) -> bool {
    (16..=128).contains(&nonce.len())
        && nonce
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

struct OsiReplayCacheInner {
    entries: HashMap<String, i64>,
    order: VecDeque<(String, i64)>,
}

/// Thread-safe replay-protection nonce cache for `osi-live-v2` envelopes.
pub struct OsiReplayCache {
    max_age_ms: i64,
    max_entries: usize,
    inner: Mutex<OsiReplayCacheInner>,
}

impl OsiReplayCache {
    pub fn new(max_age_ms: i64, max_entries: usize) -> Self {
        Self {
            max_age_ms,
            max_entries: max_entries.max(1),
            inner: Mutex::new(OsiReplayCacheInner {
                entries: HashMap::new(),
                order: VecDeque::new(),
            }),
        }
    }

    pub fn record(&self, source_app: &str, nonce: &str, now_ms: i64) -> Result<(), OsiLiveV2VerifyError> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        while let Some((front_key, front_exp)) = guard.order.front() {
            let exp = *front_exp;
            if exp <= now_ms {
                let key = front_key.clone();
                guard.order.pop_front();
                if guard.entries.get(&key).copied() == Some(exp) {
                    guard.entries.remove(&key);
                }
            } else {
                break;
            }
        }
        guard.entries.retain(|_, exp| *exp > now_ms);

        let key = format!("{source_app}:{nonce}");
        if let Some(&existing_exp) = guard.entries.get(&key) {
            if existing_exp > now_ms {
                return Err(OsiLiveV2VerifyError::new(
                    "OSI_REPLAY_DETECTED",
                    format!("Replayed OSI nonce detected for sourceApp=\"{source_app}\"."),
                ));
            }
        }

        while guard.entries.len() >= self.max_entries {
            if let Some((oldest_key, oldest_exp)) = guard.order.pop_front() {
                if guard.entries.get(&oldest_key).copied() == Some(oldest_exp) {
                    guard.entries.remove(&oldest_key);
                }
            } else {
                break;
            }
        }

        let expires_at = now_ms.saturating_add(self.max_age_ms);
        guard.entries.insert(key.clone(), expires_at);
        guard.order.push_back((key, expires_at));
        Ok(())
    }
}

impl Default for OsiReplayCache {
    fn default() -> Self {
        Self::new(DEFAULT_OSI_MAX_AGE_MS, DEFAULT_OSI_REPLAY_CACHE_MAX)
    }
}

pub fn compute_osi_live_v2_hmac_bytes(
    unsigned_envelope: &serde_json::Value,
    secret: &[u8],
) -> Result<[u8; 32], OsiLiveV2VerifyError> {
    if secret.len() < MIN_OSI_HMAC_SECRET_BYTES {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_WEAK_SECRET",
            format!(
                "OSI HMAC secret must be at least {MIN_OSI_HMAC_SECRET_BYTES} bytes; received {} bytes.",
                secret.len()
            ),
        ));
    }
    let canonical = canonical_json_jcs(unsigned_envelope)?;
    let signing_input = format!("{OSI_LIVE_V2_PROTOCOL}\n{canonical}");
    let mut mac = HmacSha256::new_from_slice(secret).map_err(|_| {
        OsiLiveV2VerifyError::new("OSI_WEAK_SECRET", "Failed to initialize HMAC-SHA256 key.")
    })?;
    mac.update(signing_input.as_bytes());
    let tag = mac.finalize().into_bytes();
    let mut out = [0u8; 32];
    out.copy_from_slice(&tag);
    Ok(out)
}

/// Signs an unsigned `osi-live-v2` envelope JSON object with HMAC-SHA256 over its
/// RFC 8785 canonical JSON representation, returning the complete signed envelope.
pub fn sign_osi_live_v2_envelope(
    unsigned_envelope: &serde_json::Value,
    secret: &[u8],
) -> Result<serde_json::Value, OsiLiveV2VerifyError> {
    let Some(obj) = unsigned_envelope.as_object() else {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "Unsigned envelope must be a JSON object.",
        ));
    };
    let mut clean = obj.clone();
    clean.remove("hmacAlg");
    clean.remove("hmacSha256");
    let clean_val = serde_json::Value::Object(clean.clone());
    let mac = compute_osi_live_v2_hmac_bytes(&clean_val, secret)?;
    clean.insert(
        "hmacAlg".to_string(),
        serde_json::Value::String("HMAC-SHA256".to_string()),
    );
    clean.insert(
        "hmacSha256".to_string(),
        serde_json::Value::String(encode_hex_lower(&mac)),
    );
    Ok(serde_json::Value::Object(clean))
}

/// Verifies an inbound `osi-live-v2` signed envelope in pure Rust using constant-time
/// HMAC-SHA256 comparison, peer allowlist checks, timestamp TTL/skew bounds, and optional
/// replay-nonce cache (recorded strictly after cryptographic verification succeeds).
pub fn verify_osi_live_v2_envelope(
    raw_envelope: &serde_json::Value,
    secret: &[u8],
    replay_cache: Option<&OsiReplayCache>,
    now_ms: i64,
    expected_target_app: Option<&str>,
) -> Result<VerifiedOsiLiveV2Envelope, OsiLiveV2VerifyError> {
    if secret.len() < MIN_OSI_HMAC_SECRET_BYTES {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_WEAK_SECRET",
            format!(
                "OSI HMAC secret must be at least {MIN_OSI_HMAC_SECRET_BYTES} bytes; received {} bytes.",
                secret.len()
            ),
        ));
    }

    let Some(obj) = raw_envelope.as_object() else {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "osi-live-v2 envelope must be a JSON object.",
        ));
    };

    if obj.get("protocol").and_then(|v| v.as_str()) != Some(OSI_LIVE_V2_PROTOCOL) {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "Missing or unsupported osi-live-v2 protocol field.",
        ));
    }

    let Some(envelope_id) = obj
        .get("envelopeId")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty() && s.len() <= 128)
    else {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "envelopeId must be a non-empty string (<= 128 chars).",
        ));
    };

    let Some(source_app) = obj.get("sourceApp").and_then(|v| v.as_str()) else {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "Missing sourceApp.",
        ));
    };
    let Some(target_app) = obj.get("targetApp").and_then(|v| v.as_str()) else {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "Missing targetApp.",
        ));
    };
    if !OSI_LIVE_V2_APPS.contains(&source_app) || !OSI_LIVE_V2_APPS.contains(&target_app) {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_APP_MISMATCH",
            "sourceApp or targetApp is not in the OSI peer allowlist.",
        ));
    }
    if source_app == target_app {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_APP_MISMATCH",
            "sourceApp and targetApp must differ to prevent reflection attacks.",
        ));
    }
    if let Some(expected_target) = expected_target_app {
        if target_app != expected_target {
            return Err(OsiLiveV2VerifyError::new(
                "OSI_APP_MISMATCH",
                format!("Expected targetApp=\"{expected_target}\", received \"{target_app}\"."),
            ));
        }
    }

    let Some(message_type) = obj
        .get("messageType")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    else {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "Missing messageType.",
        ));
    };

    let Some(nonce) = obj
        .get("nonce")
        .and_then(|v| v.as_str())
        .filter(|s| is_valid_osi_nonce(s))
    else {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "nonce must be 16..128 URL-safe alphanumeric/base64url characters.",
        ));
    };

    let Some(sent_at_iso) = obj.get("sentAtIso").and_then(|v| v.as_str()) else {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "Missing sentAtIso.",
        ));
    };
    let Some(sent_ms) = parse_rfc3339_to_epoch_ms(sent_at_iso) else {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            format!("Invalid sentAtIso timestamp \"{sent_at_iso}\"."),
        ));
    };
    if now_ms - sent_ms > DEFAULT_OSI_MAX_AGE_MS {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_EXPIRED_ENVELOPE",
            "osi-live-v2 envelope exceeded maximum age window.",
        ));
    }
    if sent_ms - now_ms > DEFAULT_OSI_MAX_FUTURE_SKEW_MS {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_FUTURE_TIMESTAMP",
            "osi-live-v2 envelope timestamp exceeds maximum future clock skew.",
        ));
    }

    let Some(payload) = obj.get("payload") else {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "Missing payload.",
        ));
    };
    let Some(payload_kind) = payload
        .as_object()
        .and_then(|p| p.get("kind"))
        .and_then(|v| v.as_str())
    else {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "payload must be a JSON object with a string kind.",
        ));
    };
    if payload_kind != message_type {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            format!("messageType \"{message_type}\" does not match payload.kind \"{payload_kind}\"."),
        ));
    }

    if obj.get("hmacAlg").and_then(|v| v.as_str()) != Some("HMAC-SHA256") {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "hmacAlg must be \"HMAC-SHA256\".",
        ));
    }
    let Some(provided_mac) = obj
        .get("hmacSha256")
        .and_then(|v| v.as_str())
        .and_then(decode_hex_32)
    else {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_ENVELOPE",
            "hmacSha256 must be a 64-character lowercase hex string.",
        ));
    };

    let mut unsigned_map = serde_json::Map::new();
    unsigned_map.insert(
        "protocol".to_string(),
        serde_json::Value::String(OSI_LIVE_V2_PROTOCOL.to_string()),
    );
    unsigned_map.insert(
        "envelopeId".to_string(),
        serde_json::Value::String(envelope_id.to_string()),
    );
    unsigned_map.insert(
        "sourceApp".to_string(),
        serde_json::Value::String(source_app.to_string()),
    );
    unsigned_map.insert(
        "targetApp".to_string(),
        serde_json::Value::String(target_app.to_string()),
    );
    unsigned_map.insert(
        "messageType".to_string(),
        serde_json::Value::String(message_type.to_string()),
    );
    unsigned_map.insert(
        "sentAtIso".to_string(),
        serde_json::Value::String(sent_at_iso.to_string()),
    );
    unsigned_map.insert(
        "nonce".to_string(),
        serde_json::Value::String(nonce.to_string()),
    );
    if let Some(seq_val) = obj.get("seq") {
        let Some(seq_u64) = seq_val.as_u64() else {
            return Err(OsiLiveV2VerifyError::new(
                "OSI_INVALID_ENVELOPE",
                "seq must be a non-negative integer.",
            ));
        };
        unsigned_map.insert("seq".to_string(), serde_json::Value::from(seq_u64));
    }
    unsigned_map.insert("payload".to_string(), payload.clone());

    let expected_mac =
        compute_osi_live_v2_hmac_bytes(&serde_json::Value::Object(unsigned_map), secret)?;
    if !constant_time_eq(&expected_mac, &provided_mac) {
        return Err(OsiLiveV2VerifyError::new(
            "OSI_INVALID_SIGNATURE",
            "HMAC-SHA256 verification failed: envelope was tampered or signed with wrong secret.",
        ));
    }

    // Record replay nonce ONLY after cryptographic authentication succeeds.
    if let Some(cache) = replay_cache {
        cache.record(source_app, nonce, now_ms)?;
    }

    Ok(VerifiedOsiLiveV2Envelope {
        envelope: raw_envelope.clone(),
        envelope_id: envelope_id.to_string(),
        source_app: source_app.to_string(),
        target_app: target_app.to_string(),
        message_type: message_type.to_string(),
        nonce: nonce.to_string(),
    })
}

/// Resolves `~/.sigcurve/desktop-runtime.json`, failing closed instead of falling back to
/// shared `/tmp` when neither `HOME` nor `USERPROFILE` is set.
pub fn try_default_desktop_runtime_path() -> Result<PathBuf, String> {
    if let Some(home) = std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()))
    {
        Ok(PathBuf::from(home)
            .join(".sigcurve")
            .join("desktop-runtime.json"))
    } else {
        Err("HOME or USERPROFILE environment variable is unset; refusing to fall back to shared /tmp for desktop-runtime.json".to_string())
    }
}

/// Returns the default Desktop runtime discovery path (`~/.sigcurve/desktop-runtime.json`).
/// Returns an empty sentinel `PathBuf` if `HOME`/`USERPROFILE` is unset (never shared `/tmp`).
pub fn default_desktop_runtime_path() -> PathBuf {
    try_default_desktop_runtime_path().unwrap_or_default()
}

/// Atomically writes `~/.sigcurve/desktop-runtime.json` with owner-only (`0o700` dir / `0o600` file on Unix) permissions.
pub fn write_desktop_runtime_file(path: &Path, info: &DesktopRuntimeFile) -> Result<(), String> {
    if path.as_os_str().is_empty() {
        return Err("desktop runtime path is empty (HOME/USERPROFILE unset)".to_string());
    }
    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            return Err(format!(
                "refusing to write desktop runtime file to symlink: {}",
                path.display()
            ));
        }
    }

    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| format!("desktop runtime path has no parent: {}", path.display()))?;
    if let Ok(pmeta) = fs::symlink_metadata(parent) {
        if pmeta.file_type().is_symlink() {
            return Err(format!(
                "refusing to use symlinked desktop runtime directory: {}",
                parent.display()
            ));
        }
        if !pmeta.file_type().is_dir() {
            return Err(format!(
                "desktop runtime parent is not a directory: {}",
                parent.display()
            ));
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true).mode(0o700);
        builder
            .create(parent)
            .map_err(|e| format!("failed to create desktop runtime dir {}: {e}", parent.display()))?;
        let pmeta = fs::symlink_metadata(parent)
            .map_err(|e| format!("failed to inspect desktop runtime dir {}: {e}", parent.display()))?;
        if pmeta.file_type().is_symlink() {
            return Err(format!(
                "refusing symlinked desktop runtime directory: {}",
                parent.display()
            ));
        }
        fs::set_permissions(parent, fs::Permissions::from_mode(0o700)).map_err(|e| {
            format!(
                "failed to enforce 0700 permissions on desktop runtime dir {}: {e}",
                parent.display()
            )
        })?;
    }
    #[cfg(not(unix))]
    {
        fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create desktop runtime dir {}: {e}", parent.display()))?;
    }

    let payload = serde_json::to_vec_pretty(info)
        .map_err(|e| format!("failed to serialize desktop runtime info: {e}"))?;

    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("desktop-runtime.json");
    let pid = std::process::id();

    let (tmp_path, mut tmp_file) = loop {
        let seq = RUNTIME_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(".{file_name}.{pid}.{seq}.tmp"));
        match fs::symlink_metadata(&candidate) {
            Ok(_) => continue,
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(format!("failed to stage desktop runtime file: {e}")),
        }

        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }

        match opts.open(&candidate) {
            Ok(f) => break (candidate, f),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("failed to create desktop runtime staging file: {e}")),
        }
    };

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Err(e) = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600)) {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!(
                "failed to enforce 0600 permissions on desktop runtime staging file: {e}"
            ));
        }
    }

    let write_res = (|| -> Result<(), std::io::Error> {
        tmp_file.write_all(&payload)?;
        tmp_file.write_all(b"\n")?;
        tmp_file.flush()?;
        tmp_file.sync_all()?;
        Ok(())
    })();
    drop(tmp_file);

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed writing desktop runtime file: {err}"));
    }

    if let Ok(meta) = fs::symlink_metadata(path) {
        if meta.file_type().is_symlink() {
            let _ = fs::remove_file(&tmp_path);
            return Err(format!(
                "refusing to replace symlink at desktop runtime path: {}",
                path.display()
            ));
        }
    }

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("failed to finalize desktop runtime file: {err}"));
    }

    Ok(())
}

/// Removes the desktop runtime discovery file if it belongs to `expected_pid` (or unconditionally when `None`).
pub fn cleanup_desktop_runtime_file(path: &Path, expected_pid: Option<u32>) {
    if let Some(pid) = expected_pid {
        if let Ok(raw) = fs::read_to_string(path) {
            if let Ok(parsed) = serde_json::from_str::<DesktopRuntimeFile>(&raw) {
                if parsed.pid != pid {
                    return;
                }
            }
        }
    }
    let _ = fs::remove_file(path);
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WsBridgeStatus {
    pub running: bool,
    pub host: String,
    pub port: u16,
    pub url: String,
    pub connected_clients: usize,
    pub allowed_origins: Vec<String>,
}

/// Strict WebSocket `Host` header allowlist to prevent DNS rebinding attacks against the
/// localhost `:47841` SigCurve canvas bridge.
///
/// Allowed (case-insensitive):
/// - `127.0.0.1:<expected_port>`
/// - `localhost:<expected_port>`
/// - `[::1]:<expected_port>`
/// (and bare `127.0.0.1`, `localhost`, `[::1]` only when `expected_port == 80`).
pub fn is_allowed_host(host: Option<&str>, expected_port: u16) -> bool {
    let raw = match host {
        Some(v) => v,
        None => return false,
    };

    if raw.is_empty()
        || raw
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
        || raw.contains('/')
        || raw.contains('@')
        || raw.contains('?')
        || raw.contains('#')
    {
        return false;
    }

    let lower = raw.to_ascii_lowercase();
    let expected_v4 = format!("127.0.0.1:{expected_port}");
    let expected_lh = format!("localhost:{expected_port}");
    let expected_v6 = format!("[::1]:{expected_port}");

    if lower == expected_v4 || lower == expected_lh || lower == expected_v6 {
        return true;
    }

    if expected_port == 80 && matches!(lower.as_str(), "127.0.0.1" | "localhost" | "[::1]") {
        return true;
    }

    false
}

fn configured_extra_allowed_origins() -> Vec<String> {
    let raw = match std::env::var("SIGCURVE_ALLOWED_ORIGINS") {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    raw.split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| {
            !s.is_empty()
                && !s.contains('*')
                && !s
                    .bytes()
                    .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
                && !s.contains('@')
                && !s.contains('?')
                && !s.contains('#')
                && (s.starts_with("http://")
                    || s.starts_with("https://")
                    || s.starts_with("tauri://"))
        })
        .collect()
}

/// Strict WebSocket `Origin` header allowlist for the localhost `:47841` SigCurve canvas bridge.
///
/// Allowed by default:
/// - `None` (no `Origin` header — non-browser CLI / MCP clients)
/// - `tauri://localhost`
/// - `http://tauri.localhost` (Tauri v2 Windows default WebView2 origin)
/// - `https://tauri.localhost`
/// - Exact origins explicitly listed in `extra_allowed_origins` (or `SIGCURVE_ALLOWED_ORIGINS`)
///
/// Wildcard `http://localhost:<any-port>` / `http://127.0.0.1:<any-port>` origins are REJECTED
/// by default to prevent cross-origin localhost hijacking from unrelated local dev servers.
pub fn is_allowed_origin(origin: Option<&str>) -> bool {
    let env_extra = configured_extra_allowed_origins();
    is_allowed_origin_with_extra(origin, &env_extra)
}

pub fn is_allowed_origin_with_extra(origin: Option<&str>, extra_allowed: &[String]) -> bool {
    let raw = match origin {
        None => return true,
        Some(v) => v,
    };

    if raw.is_empty()
        || raw
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
        || raw.contains('@')
        || raw.contains('?')
        || raw.contains('#')
    {
        return false;
    }

    let lower = raw.to_ascii_lowercase();
    if lower == "tauri://localhost"
        || lower == "http://tauri.localhost"
        || lower == "https://tauri.localhost"
    {
        return true;
    }

    extra_allowed
        .iter()
        .any(|allowed| !allowed.is_empty() && !allowed.contains('*') && allowed.eq_ignore_ascii_case(&lower))
}

pub fn allowed_origin_patterns() -> Vec<String> {
    let mut origins = vec![
        "tauri://localhost".to_string(),
        "http://tauri.localhost".to_string(),
        "https://tauri.localhost".to_string(),
    ];
    for extra in configured_extra_allowed_origins() {
        if !origins.contains(&extra) {
            origins.push(extra);
        }
    }
    origins
}

#[derive(Debug, Clone)]
struct BroadcastEnvelope {
    sender_id: Option<u64>,
    payload: String,
}

#[derive(Debug, Clone, Copy)]
struct WsTimeouts {
    handshake: Duration,
    write: Duration,
    read_idle: Duration,
}

impl Default for WsTimeouts {
    fn default() -> Self {
        Self {
            handshake: WS_HANDSHAKE_TIMEOUT,
            write: WS_WRITE_TIMEOUT,
            read_idle: WS_READ_IDLE_TIMEOUT,
        }
    }
}

struct ClientCounterGuard {
    counter: Arc<AtomicUsize>,
}

impl ClientCounterGuard {
    fn new(counter: Arc<AtomicUsize>) -> Self {
        counter.fetch_add(1, Ordering::SeqCst);
        Self { counter }
    }
}

impl Drop for ClientCounterGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::SeqCst);
    }
}

pub struct WsBridgeHandle {
    addr: SocketAddr,
    running: Arc<AtomicBool>,
    connected_clients: Arc<AtomicUsize>,
    broadcast_tx: broadcast::Sender<BroadcastEnvelope>,
    shutdown_tx: watch::Sender<bool>,
    handoff_token: Arc<String>,
    runtime_file_path: Option<PathBuf>,
}

impl WsBridgeHandle {
    /// Starts the localhost-only WebSocket bridge server bound strictly to `127.0.0.1:<port>`.
    /// Pass `port = 0` to bind an OS-assigned ephemeral port (useful in tests).
    pub async fn start(port: u16) -> Result<Self, std::io::Error> {
        Self::start_with_config(port, WsBridgeConfig::default()).await
    }

    /// Starts the WebSocket bridge with explicit handoff token, focus callback, and optional
    /// `~/.sigcurve/desktop-runtime.json` discovery file.
    pub async fn start_with_config(
        port: u16,
        config: WsBridgeConfig,
    ) -> Result<Self, std::io::Error> {
        Self::start_inner(port, config, WsTimeouts::default()).await
    }

    async fn start_inner(
        port: u16,
        config: WsBridgeConfig,
        timeouts: WsTimeouts,
    ) -> Result<Self, std::io::Error> {
        let max_clients = config.max_clients;
        let bind_addr = format!("{DEFAULT_WS_HOST}:{port}");
        let listener = TcpListener::bind(&bind_addr).await?;
        let local_addr = listener.local_addr()?;
        let bound_port = local_addr.port();

        let handoff_token = Arc::new(config.handoff_token);
        let on_handoff_focus = config.on_handoff_focus;
        let runtime_file_path = config.runtime_file_path;

        if let Some(ref rt_path) = runtime_file_path {
            let rt_info = DesktopRuntimeFile {
                version: env!("CARGO_PKG_VERSION").to_string(),
                pid: std::process::id(),
                ws_url: format!("ws://{}:{}", local_addr.ip(), bound_port),
                handoff_token: (*handoff_token).clone(),
            };
            let _ = write_desktop_runtime_file(rt_path, &rt_info);
        }

        let running = Arc::new(AtomicBool::new(true));
        let connected_clients = Arc::new(AtomicUsize::new(0));
        let next_client_id = Arc::new(AtomicU64::new(1));
        let pre_handshake_cap = MAX_PRE_HANDSHAKE_CONNS.max(max_clients.saturating_mul(2));
        let pre_handshake_semaphore = Arc::new(Semaphore::new(pre_handshake_cap));
        let client_semaphore = Arc::new(Semaphore::new(max_clients));
        let osi_replay_cache = Arc::new(OsiReplayCache::default());
        let (broadcast_tx, _) = broadcast::channel::<BroadcastEnvelope>(WS_BROADCAST_CAPACITY);
        let (shutdown_tx, mut shutdown_rx) = watch::channel::<bool>(false);

        let running_bg = Arc::clone(&running);
        let clients_bg = Arc::clone(&connected_clients);
        let next_id_bg = Arc::clone(&next_client_id);
        let tx_bg = broadcast_tx.clone();
        let token_bg = Arc::clone(&handoff_token);
        let focus_bg = on_handoff_focus.clone();
        let replay_bg = Arc::clone(&osi_replay_cache);

        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = wait_shutdown(&mut shutdown_rx) => {
                        break;
                    }
                    accepted = listener.accept() => {
                        let (mut stream, _peer) = match accepted {
                            Ok(pair) => pair,
                            Err(_) => continue,
                        };
                        let pre_permit = match Arc::clone(&pre_handshake_semaphore).try_acquire_owned() {
                            Ok(p) => p,
                            Err(_) => {
                                tokio::spawn(async move {
                                    let _ = tokio::time::timeout(
                                        Duration::from_millis(500),
                                        stream.write_all(
                                            b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                                        ),
                                    )
                                    .await;
                                    let _ = stream.shutdown().await;
                                });
                                continue;
                            }
                        };
                        let client_id = next_id_bg.fetch_add(1, Ordering::SeqCst);
                        let clients = Arc::clone(&clients_bg);
                        let c_sem = Arc::clone(&client_semaphore);
                        let tx = tx_bg.clone();
                        let client_shutdown = shutdown_rx.clone();
                        let client_token = Arc::clone(&token_bg);
                        let client_focus = focus_bg.clone();
                        let client_replay = Arc::clone(&replay_bg);
                        tokio::spawn(async move {
                            handle_connection(
                                client_id,
                                bound_port,
                                stream,
                                pre_permit,
                                c_sem,
                                clients,
                                tx,
                                client_shutdown,
                                timeouts,
                                client_token,
                                client_focus,
                                client_replay,
                            )
                            .await;
                        });
                    }
                }
            }
            running_bg.store(false, Ordering::SeqCst);
        });

        Ok(Self {
            addr: local_addr,
            running,
            connected_clients,
            broadcast_tx,
            shutdown_tx,
            handoff_token,
            runtime_file_path,
        })
    }

    pub fn addr(&self) -> SocketAddr {
        self.addr
    }

    pub fn handoff_token(&self) -> &str {
        &self.handoff_token
    }

    pub fn runtime_file_path(&self) -> Option<&Path> {
        self.runtime_file_path.as_deref()
    }

    pub fn broadcast(&self, payload: String) -> Result<(), String> {
        if payload.len() > MAX_WS_PAYLOAD_BYTES {
            return Err(format!(
                "WebSocket payload ({} bytes) exceeds maximum allowed size ({MAX_WS_PAYLOAD_BYTES} bytes)",
                payload.len()
            ));
        }
        let _ = self.broadcast_tx.send(BroadcastEnvelope {
            sender_id: None,
            payload,
        });
        Ok(())
    }

    pub fn status(&self) -> WsBridgeStatus {
        WsBridgeStatus {
            running: self.running.load(Ordering::SeqCst),
            host: self.addr.ip().to_string(),
            port: self.addr.port(),
            url: format!("ws://{}:{}", self.addr.ip(), self.addr.port()),
            connected_clients: self.connected_clients.load(Ordering::SeqCst),
            allowed_origins: allowed_origin_patterns(),
        }
    }

    pub fn shutdown(&mut self) {
        let _ = self.shutdown_tx.send(true);
        self.running.store(false, Ordering::SeqCst);
        if let Some(ref rt_path) = self.runtime_file_path {
            cleanup_desktop_runtime_file(rt_path, Some(std::process::id()));
        }
    }
}

impl Drop for WsBridgeHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

async fn wait_shutdown(rx: &mut watch::Receiver<bool>) {
    if *rx.borrow() {
        return;
    }
    while rx.changed().await.is_ok() {
        if *rx.borrow() {
            return;
        }
    }
}

fn forbidden_response(reason: &str) -> ErrorResponse {
    Response::builder()
        .status(StatusCode::FORBIDDEN)
        .body(Some(reason.to_string()))
        .unwrap()
}

fn unauthorized_response(reason: &str) -> ErrorResponse {
    Response::builder()
        .status(StatusCode::UNAUTHORIZED)
        .body(Some(reason.to_string()))
        .unwrap()
}

/// Validates per-launch Bearer token on WebSocket upgrade via either:
/// - `Authorization: Bearer <token>` header (CLI, MCP server, BioSuite apps)
/// - `?token=<token>` query parameter (trusted Tauri WebView browser WebSocket API)
fn is_authorized_ws_upgrade(req: &Request, expected_token: &str) -> bool {
    if expected_token.is_empty() {
        return false;
    }
    let mut auth_iter = req.headers().get_all("authorization").iter();
    if let Some(first_auth) = auth_iter.next() {
        if auth_iter.next().is_some() {
            return false;
        }
        if let Ok(raw) = first_auth.to_str() {
            let trimmed = raw.trim();
            if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
                let candidate = trimmed[7..].trim();
                if constant_time_eq(candidate.as_bytes(), expected_token.as_bytes()) {
                    return true;
                }
            }
        }
    }
    if let Some(query) = req.uri().query() {
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "token" && constant_time_eq(v.as_bytes(), expected_token.as_bytes()) {
                    return true;
                }
            }
        }
    }
    false
}

fn service_unavailable_response(reason: &str) -> ErrorResponse {
    Response::builder()
        .status(StatusCode::SERVICE_UNAVAILABLE)
        .body(Some(reason.to_string()))
        .unwrap()
}

#[allow(clippy::too_many_arguments)]
async fn handle_connection(
    client_id: u64,
    expected_port: u16,
    stream: tokio::net::TcpStream,
    pre_handshake_permit: OwnedSemaphorePermit,
    client_semaphore: Arc<Semaphore>,
    connected_clients: Arc<AtomicUsize>,
    broadcast_tx: broadcast::Sender<BroadcastEnvelope>,
    mut shutdown_rx: watch::Receiver<bool>,
    timeouts: WsTimeouts,
    handoff_token: Arc<String>,
    on_handoff_focus: Option<HandoffFocusCallback>,
    osi_replay_cache: Arc<OsiReplayCache>,
) {
    let mut ws_config = WebSocketConfig::default();
    ws_config.max_message_size = Some(MAX_WS_PAYLOAD_BYTES);
    ws_config.max_frame_size = Some(MAX_WS_PAYLOAD_BYTES);

    let acquired_client_permit: Arc<std::sync::Mutex<Option<OwnedSemaphorePermit>>> =
        Arc::new(std::sync::Mutex::new(None));
    let permit_slot = Arc::clone(&acquired_client_permit);
    let client_sem_cb = Arc::clone(&client_semaphore);
    let upgrade_token = Arc::clone(&handoff_token);

    let handshake_fut = accept_hdr_async_with_config(
        stream,
        move |req: &Request, response: Response| -> Result<Response, ErrorResponse> {
            // 1. Validate Host header: exactly one loopback Host matching expected_port.
            let mut host_iter = req.headers().get_all("host").iter();
            let first_host = host_iter.next();
            if host_iter.next().is_some() {
                return Err(forbidden_response("Forbidden Duplicate Host"));
            }
            let host_hdr = match first_host {
                None => None,
                Some(val) => match val.to_str() {
                    Ok(s) => Some(s),
                    Err(_) => return Err(forbidden_response("Forbidden Host")),
                },
            };
            if !is_allowed_host(host_hdr, expected_port) {
                return Err(forbidden_response("Forbidden Host"));
            }

            // 2. Validate Origin header: at most one allowlisted Origin.
            let mut origin_iter = req.headers().get_all("origin").iter();
            let first_origin = origin_iter.next();
            if origin_iter.next().is_some() {
                return Err(forbidden_response("Forbidden Duplicate Origin"));
            }

            let origin_hdr = match first_origin {
                None => None,
                Some(val) => match val.to_str() {
                    Ok(s) => Some(s),
                    Err(_) => return Err(forbidden_response("Forbidden Origin")),
                },
            };

            if !is_allowed_origin(origin_hdr) {
                return Err(forbidden_response("Forbidden Origin"));
            }

            // 3. P0-SC-3: Require per-launch Bearer / query token on WS upgrade so unauthenticated
            // local clients can never eavesdrop on workspace broadcasts or inject messages.
            if !is_authorized_ws_upgrade(req, &upgrade_token) {
                return Err(unauthorized_response(
                    "Unauthorized: missing or invalid WS bridge token",
                ));
            }

            // 4. Acquire a post-handshake active client slot only after Upgrade headers validate,
            // so stalled raw TCP connections cannot exhaust active client permits.
            match Arc::clone(&client_sem_cb).try_acquire_owned() {
                Ok(p) => {
                    if let Ok(mut guard) = permit_slot.lock() {
                        *guard = Some(p);
                    }
                    Ok(response)
                }
                Err(_) => Err(service_unavailable_response("Too many WS bridge clients")),
            }
        },
        Some(ws_config),
    );

    let ws_stream = tokio::select! {
        _ = wait_shutdown(&mut shutdown_rx) => return,
        res = tokio::time::timeout(timeouts.handshake, handshake_fut) => {
            match res {
                Ok(Ok(s)) => s,
                Ok(Err(_)) | Err(_) => return,
            }
        }
    };

    // Release pre-handshake permit immediately once upgraded.
    drop(pre_handshake_permit);

    let _client_permit = match acquired_client_permit.lock().ok().and_then(|mut g| g.take()) {
        Some(p) => p,
        None => return,
    };

    let _counter_guard = ClientCounterGuard::new(connected_clients);
    let (mut ws_sink, mut ws_source) = ws_stream.split();
    let mut rx = broadcast_tx.subscribe();
    let mut awaiting_pong = false;

    // Persistent pinned read-idle sleep reset ONLY on inbound frames so outbound broadcasts
    // never starve keepalive Pings on dead clients.
    let idle_sleep = tokio::time::sleep(timeouts.read_idle);
    tokio::pin!(idle_sleep);

    loop {
        tokio::select! {
            _ = wait_shutdown(&mut shutdown_rx) => {
                let _ = tokio::time::timeout(
                    Duration::from_millis(500),
                    ws_sink.send(Message::Close(None)),
                )
                .await;
                break;
            }
            _ = &mut idle_sleep => {
                if awaiting_pong {
                    // Peer failed to answer keepalive ping within timeout window.
                    break;
                }
                awaiting_pong = true;
                let ping_res = tokio::time::timeout(
                    timeouts.write,
                    ws_sink.send(Message::Ping(Vec::new().into())),
                )
                .await;
                if !matches!(ping_res, Ok(Ok(()))) {
                    break;
                }
                idle_sleep.as_mut().reset(tokio::time::Instant::now() + timeouts.read_idle);
            }
            incoming = ws_source.next() => {
                idle_sleep.as_mut().reset(tokio::time::Instant::now() + timeouts.read_idle);
                match incoming {
                    Some(Ok(Message::Text(txt))) => {
                        awaiting_pong = false;
                        if txt.len() <= MAX_WS_PAYLOAD_BYTES {
                            let raw = txt.to_string();
                            match serde_json::from_str::<serde_json::Value>(&raw) {
                                Ok(parsed) => {
                                    // Support direct raw `osi-live-v2` HMAC-SHA256 envelopes as well as
                                    // wrapped `{"type":"osi_live_v2","envelope":...}` frames alongside
                                    // legacy `suite_handoff` fallback.
                                    let is_raw_osi_live_v2 = parsed
                                        .as_object()
                                        .map(|obj| {
                                            obj.get("protocol").and_then(|v| v.as_str())
                                                == Some(OSI_LIVE_V2_PROTOCOL)
                                                && !obj.contains_key("type")
                                        })
                                        .unwrap_or(false);

                                    if is_raw_osi_live_v2 {
                                        let verify_res = verify_osi_live_v2_envelope(
                                            &parsed,
                                            handoff_token.as_bytes(),
                                            Some(&osi_replay_cache),
                                            current_epoch_ms(),
                                            None,
                                        );
                                        match verify_res {
                                            Ok(verified) => {
                                                let forwarded = serde_json::json!({
                                                    "type": "osi_live_v2",
                                                    "envelope": verified.envelope
                                                });
                                                let _ = broadcast_tx.send(BroadcastEnvelope {
                                                    sender_id: Some(client_id),
                                                    payload: forwarded.to_string(),
                                                });
                                                if let Some(cb) = on_handoff_focus.as_ref() {
                                                    cb();
                                                }
                                                let ok_ack = serde_json::json!({
                                                    "type": "osi_live_v2_ack",
                                                    "ok": true,
                                                    "envelopeId": verified.envelope_id,
                                                    "messageType": verified.message_type
                                                });
                                                let send_res = tokio::time::timeout(
                                                    timeouts.write,
                                                    ws_sink.send(Message::Text(
                                                        ok_ack.to_string().into(),
                                                    )),
                                                )
                                                .await;
                                                if !matches!(send_res, Ok(Ok(()))) {
                                                    break;
                                                }
                                            }
                                            Err(err) => {
                                                let reject_ack = serde_json::json!({
                                                    "type": "osi_live_v2_ack",
                                                    "ok": false,
                                                    "error": err.code,
                                                    "message": err.message
                                                });
                                                let send_res = tokio::time::timeout(
                                                    timeouts.write,
                                                    ws_sink.send(Message::Text(
                                                        reject_ack.to_string().into(),
                                                    )),
                                                )
                                                .await;
                                                if !matches!(send_res, Ok(Ok(()))) {
                                                    break;
                                                }
                                            }
                                        }
                                        continue;
                                    }

                                    // Strictly require a JSON object whose `"type"` field is a
                                    // non-empty JSON string. Rejecting non-string `"type"` values
                                    // (such as `["suite_handoff"]`) prevents type-confusion auth
                                    // bypasses against downstream JS clients that coerce values.
                                    let event_type = match parsed
                                        .as_object()
                                        .and_then(|obj| obj.get("type"))
                                        .and_then(|v| v.as_str())
                                        .map(str::trim)
                                        .filter(|s| !s.is_empty())
                                    {
                                        Some(t) => t,
                                        None => {
                                            let err_msg = serde_json::json!({
                                                "type": "error",
                                                "status": "error",
                                                "payload": {
                                                    "message": "Invalid bridge message: missing or non-string 'type' field"
                                                }
                                            });
                                            let send_res = tokio::time::timeout(
                                                timeouts.write,
                                                ws_sink.send(Message::Text(
                                                    err_msg.to_string().into(),
                                                )),
                                            )
                                            .await;
                                            if !matches!(send_res, Ok(Ok(()))) {
                                                break;
                                            }
                                            continue;
                                        }
                                    };

                                    if event_type.eq_ignore_ascii_case("osi_live_v2") {
                                        let candidate = parsed
                                            .get("envelope")
                                            .or_else(|| parsed.get("payload"))
                                            .unwrap_or(&serde_json::Value::Null);
                                        let verify_res = verify_osi_live_v2_envelope(
                                            candidate,
                                            handoff_token.as_bytes(),
                                            Some(&osi_replay_cache),
                                            current_epoch_ms(),
                                            None,
                                        );
                                        match verify_res {
                                            Ok(verified) => {
                                                let forwarded = serde_json::json!({
                                                    "type": "osi_live_v2",
                                                    "envelope": verified.envelope
                                                });
                                                let _ = broadcast_tx.send(BroadcastEnvelope {
                                                    sender_id: Some(client_id),
                                                    payload: forwarded.to_string(),
                                                });
                                                if let Some(cb) = on_handoff_focus.as_ref() {
                                                    cb();
                                                }
                                                let ok_ack = serde_json::json!({
                                                    "type": "osi_live_v2_ack",
                                                    "ok": true,
                                                    "envelopeId": verified.envelope_id,
                                                    "messageType": verified.message_type
                                                });
                                                let send_res = tokio::time::timeout(
                                                    timeouts.write,
                                                    ws_sink.send(Message::Text(
                                                        ok_ack.to_string().into(),
                                                    )),
                                                )
                                                .await;
                                                if !matches!(send_res, Ok(Ok(()))) {
                                                    break;
                                                }
                                            }
                                            Err(err) => {
                                                let reject_ack = serde_json::json!({
                                                    "type": "osi_live_v2_ack",
                                                    "ok": false,
                                                    "error": err.code,
                                                    "message": err.message
                                                });
                                                let send_res = tokio::time::timeout(
                                                    timeouts.write,
                                                    ws_sink.send(Message::Text(
                                                        reject_ack.to_string().into(),
                                                    )),
                                                )
                                                .await;
                                                if !matches!(send_res, Ok(Ok(()))) {
                                                    break;
                                                }
                                            }
                                        }
                                        continue;
                                    }

                                    if event_type.eq_ignore_ascii_case("suite_handoff") {
                                        let provided_token =
                                            parsed.get("token").and_then(|v| v.as_str());
                                        let authorized = provided_token
                                            .map(|t| {
                                                constant_time_eq(
                                                    t.as_bytes(),
                                                    handoff_token.as_bytes(),
                                                )
                                            })
                                            .unwrap_or(false);

                                        if !authorized {
                                            let reject_ack = serde_json::json!({
                                                "type": "suite_handoff_ack",
                                                "ok": false,
                                                "error": "unauthorized"
                                            });
                                            let send_res = tokio::time::timeout(
                                                timeouts.write,
                                                ws_sink.send(Message::Text(
                                                    reject_ack.to_string().into(),
                                                )),
                                            )
                                            .await;
                                            if !matches!(send_res, Ok(Ok(()))) {
                                                break;
                                            }
                                            continue;
                                        }

                                        let payload_val = parsed
                                            .get("payload")
                                            .cloned()
                                            .unwrap_or(serde_json::Value::Null);
                                        let handoff_id = payload_val
                                            .get("handoffId")
                                            .and_then(|v| v.as_str())
                                            .or_else(|| {
                                                parsed.get("handoffId").and_then(|v| v.as_str())
                                            });

                                        // Strip token before forwarding to SigCurve webview.
                                        let forwarded = serde_json::json!({
                                            "type": "suite_handoff",
                                            "payload": payload_val
                                        });
                                        let _ = broadcast_tx.send(BroadcastEnvelope {
                                            sender_id: Some(client_id),
                                            payload: forwarded.to_string(),
                                        });

                                        if let Some(cb) = on_handoff_focus.as_ref() {
                                            cb();
                                        }

                                        let mut ok_ack = serde_json::json!({
                                            "type": "suite_handoff_ack",
                                            "ok": true
                                        });
                                        if let Some(id_str) = handoff_id {
                                            ok_ack["handoffId"] =
                                                serde_json::Value::String(id_str.to_string());
                                        }
                                        let send_res = tokio::time::timeout(
                                            timeouts.write,
                                            ws_sink.send(Message::Text(
                                                ok_ack.to_string().into(),
                                            )),
                                        )
                                        .await;
                                        if !matches!(send_res, Ok(Ok(()))) {
                                            break;
                                        }
                                        continue;
                                    }

                                    let msg_id = parsed.get("id").and_then(|v| v.as_str()).map(str::to_string);

                                    if event_type != "ping" {
                                        // Strip any embedded token field before forwarding to peers
                                        let sanitized = if parsed
                                            .as_object()
                                            .map(|m| m.contains_key("token"))
                                            .unwrap_or(false)
                                        {
                                            let mut copy = parsed.clone();
                                            if let Some(obj) = copy.as_object_mut() {
                                                obj.remove("token");
                                            }
                                            copy.to_string()
                                        } else {
                                            raw
                                        };
                                        let _ = broadcast_tx.send(BroadcastEnvelope {
                                            sender_id: Some(client_id),
                                            payload: sanitized,
                                        });
                                    }

                                    let mut ack = serde_json::json!({
                                        "type": "ack",
                                        "event": event_type,
                                        "status": "ok"
                                    });
                                    if let Some(id_val) = msg_id {
                                        ack["id"] = serde_json::Value::String(id_val);
                                    }
                                    let send_res = tokio::time::timeout(
                                        timeouts.write,
                                        ws_sink.send(Message::Text(ack.to_string().into())),
                                    )
                                    .await;
                                    if !matches!(send_res, Ok(Ok(()))) {
                                        break;
                                    }
                                }
                                Err(_) => {
                                    let err_msg = serde_json::json!({
                                        "type": "error",
                                        "status": "error",
                                        "payload": { "message": "Invalid JSON bridge message" }
                                    });
                                    let send_res = tokio::time::timeout(
                                        timeouts.write,
                                        ws_sink.send(Message::Text(err_msg.to_string().into())),
                                    )
                                    .await;
                                    if !matches!(send_res, Ok(Ok(()))) {
                                        break;
                                    }
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        awaiting_pong = false;
                        let send_res = tokio::time::timeout(
                            timeouts.write,
                            ws_sink.send(Message::Pong(payload)),
                        )
                        .await;
                        if !matches!(send_res, Ok(Ok(()))) {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_))) => {
                        awaiting_pong = false;
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(_)) => {
                        awaiting_pong = false;
                    }
                }
            }
            outbound = rx.recv() => {
                match outbound {
                    Ok(env) => {
                        // Exclude sender so clients never receive their own broadcasts echoed back.
                        if env.sender_id == Some(client_id) {
                            continue;
                        }
                        let send_res = tokio::time::timeout(
                            timeouts.write,
                            ws_sink.send(Message::Text(env.payload.into())),
                        )
                        .await;
                        if !matches!(send_res, Ok(Ok(()))) {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncReadExt;
    use tokio::net::TcpStream;
    use tokio_tungstenite::connect_async;
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    use tokio_tungstenite::tungstenite::http::HeaderValue;

    async fn send_raw_upgrade(addr: SocketAddr, raw_request: &str) -> String {
        let mut stream = TcpStream::connect(addr).await.unwrap();
        stream.write_all(raw_request.as_bytes()).await.unwrap();
        let mut buf = vec![0u8; 1024];
        let n = tokio::time::timeout(Duration::from_secs(2), stream.read(&mut buf))
            .await
            .expect("timed out reading HTTP response")
            .expect("failed reading HTTP response");
        String::from_utf8_lossy(&buf[..n]).into_owned()
    }

    #[test]
    fn allows_valid_tauri_explicit_and_missing_origins_and_rejects_wildcard_localhost() {
        assert!(is_allowed_origin(None));
        assert!(is_allowed_origin(Some("tauri://localhost")));
        assert!(is_allowed_origin(Some("http://tauri.localhost")));
        assert!(is_allowed_origin(Some("https://tauri.localhost")));
        assert!(is_allowed_origin(Some("HTTP://TAURI.LOCALHOST")));

        // Wildcard localhost ports must be rejected by default to prevent cross-origin hijacking.
        assert!(!is_allowed_origin(Some("http://localhost")));
        assert!(!is_allowed_origin(Some("http://localhost:5173")));
        assert!(!is_allowed_origin(Some("http://localhost:47841")));
        assert!(!is_allowed_origin(Some("http://127.0.0.1")));
        assert!(!is_allowed_origin(Some("http://127.0.0.1:5173")));
        assert!(!is_allowed_origin(Some("HTTP://LOCALHOST:3000")));

        // Explicitly configured origins are accepted when matched exactly.
        let extra = vec!["http://localhost:5173".to_string()];
        assert!(is_allowed_origin_with_extra(
            Some("http://localhost:5173"),
            &extra
        ));
        assert!(!is_allowed_origin_with_extra(
            Some("http://localhost:8888"),
            &extra
        ));
    }

    #[test]
    fn rejects_spoofed_null_malicious_and_malformed_origins() {
        let rejected = [
            "",
            "null",
            "NULL",
            "   ",
            "http://localhost.evil.com",
            "http://localhost.evil.com:5173",
            "http://127.0.0.1.evil.com:5173",
            "http://evil.localhost:5173",
            "https://evil.example",
            "https://evil.com",
            "https://localhost:5173",
            "http://tauri.localhost.evil.com",
            "tauri://localhost.evil.com",
            "https://tauri.localhost.evil.com",
            "http://localhost@evil.com",
            "http://localhost:5173/extra",
            "http://localhost:0",
            "http://localhost:080",
            "http://localhost:99999",
            "http://localhost:abc",
            "http://0.0.0.0:5173",
            "ws://localhost:47841",
            "file://",
            "http://localhost:5173\r\nX-Injected: 1",
        ];

        for origin in rejected {
            assert!(
                !is_allowed_origin(Some(origin)),
                "Origin '{origin}' MUST be rejected"
            );
        }
    }

    #[test]
    fn validates_loopback_host_header_and_blocks_dns_rebinding() {
        assert!(is_allowed_host(Some("127.0.0.1:47841"), 47841));
        assert!(is_allowed_host(Some("localhost:47841"), 47841));
        assert!(is_allowed_host(Some("LOCALHOST:47841"), 47841));
        assert!(is_allowed_host(Some("[::1]:47841"), 47841));
        assert!(is_allowed_host(Some("localhost"), 80));

        let rejected = [
            None,
            Some(""),
            Some("evil.com:47841"),
            Some("localhost.evil.com:47841"),
            Some("127.0.0.1:9999"),
            Some("localhost"),
            Some("0.0.0.0:47841"),
            Some("127.0.0.1:47841/path"),
            Some("user@localhost:47841"),
            Some("localhost:47841\r\nX-Test: 1"),
        ];
        for host in rejected {
            assert!(
                !is_allowed_host(host, 47841),
                "Host '{host:?}' MUST be rejected"
            );
        }
    }

    #[tokio::test]
    async fn live_ws_bridge_rejects_spoofed_null_duplicate_headers_dns_rebinding_and_broadcasts() {
        let mut bridge = WsBridgeHandle::start(0).await.unwrap();
        let addr = bridge.addr();
        let port = addr.port();
        let url = bridge.status().url;

        // 1. Spoofed origin must be rejected with HTTP 403.
        let mut evil_req = url.as_str().into_client_request().unwrap();
        evil_req.headers_mut().insert(
            "Origin",
            HeaderValue::from_static("http://localhost.evil.com"),
        );
        assert!(
            connect_async(evil_req).await.is_err(),
            "spoofed origin handshake must fail"
        );

        // 2. Null origin must be rejected with HTTP 403.
        let mut null_req = url.as_str().into_client_request().unwrap();
        null_req
            .headers_mut()
            .insert("Origin", HeaderValue::from_static("null"));
        assert!(
            connect_async(null_req).await.is_err(),
            "null origin handshake must fail"
        );

        // 3. Duplicate Origin headers must be rejected with HTTP 403.
        let dup_origin_http = format!(
            "GET / HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             Upgrade: websocket\r\n\
             Connection: Upgrade\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Sec-WebSocket-Version: 13\r\n\
             Origin: http://localhost:5173\r\n\
             Origin: https://evil.example\r\n\r\n"
        );
        let dup_origin_resp = send_raw_upgrade(addr, &dup_origin_http).await;
        assert!(
            dup_origin_resp.contains("403 Forbidden"),
            "duplicate Origin headers must return 403, got: {dup_origin_resp}"
        );

        // 4. Duplicate Host headers must be rejected with HTTP 403.
        let dup_host_http = format!(
            "GET / HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             Host: evil.example:{port}\r\n\
             Upgrade: websocket\r\n\
             Connection: Upgrade\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Sec-WebSocket-Version: 13\r\n\r\n"
        );
        let dup_host_resp = send_raw_upgrade(addr, &dup_host_http).await;
        assert!(
            dup_host_resp.contains("403 Forbidden") || dup_host_resp.contains("400 Bad Request"),
            "duplicate Host headers must be rejected, got: {dup_host_resp}"
        );

        // 5. DNS-rebinding Host header must be rejected with HTTP 403.
        let mut rebind_req = url.as_str().into_client_request().unwrap();
        rebind_req.headers_mut().insert(
            "Host",
            HeaderValue::from_str(&format!("evil.example:{port}")).unwrap(),
        );
        assert!(
            connect_async(rebind_req).await.is_err(),
            "DNS-rebinding Host header must be rejected"
        );

        // 5b. Missing or invalid Bearer/query token MUST be rejected with 401 Unauthorized.
        let unauth_req = url.as_str().into_client_request().unwrap();
        assert!(
            connect_async(unauth_req).await.is_err(),
            "unauthenticated WS upgrade MUST fail with 401"
        );
        let unauth_raw = format!(
            "GET / HTTP/1.1\r\n\
             Host: 127.0.0.1:{port}\r\n\
             Upgrade: websocket\r\n\
             Connection: Upgrade\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Sec-WebSocket-Version: 13\r\n\r\n"
        );
        let unauth_resp = send_raw_upgrade(addr, &unauth_raw).await;
        assert!(
            unauth_resp.contains("401 Unauthorized"),
            "missing token must return 401 Unauthorized, got: {unauth_resp}"
        );

        let token = bridge.handoff_token().to_string();
        let auth_hdr = HeaderValue::from_str(&format!("Bearer {token}")).unwrap();

        // 6. Windows Tauri v2 http://tauri.localhost origin with valid query token must be accepted.
        let mut win_tauri_req = format!("{url}/?token={token}").into_client_request().unwrap();
        win_tauri_req.headers_mut().insert(
            "Origin",
            HeaderValue::from_static("http://tauri.localhost"),
        );
        let (mut win_ws, _) = connect_async(win_tauri_req).await.unwrap();
        let _ = win_ws.close(None).await;

        // 7. Wildcard localhost browser origin is rejected by default; Tauri origin and CLI (no Origin) connect with valid token and exchange events.
        let mut wildcard_req = url.as_str().into_client_request().unwrap();
        wildcard_req
            .headers_mut()
            .insert("Origin", HeaderValue::from_static("http://localhost:5173"));
        wildcard_req
            .headers_mut()
            .insert("Authorization", auth_hdr.clone());
        assert!(
            connect_async(wildcard_req).await.is_err(),
            "wildcard http://localhost:5173 origin must be rejected by default"
        );

        let mut browser_req = format!("{url}/?token={token}").into_client_request().unwrap();
        browser_req
            .headers_mut()
            .insert("Origin", HeaderValue::from_static("tauri://localhost"));
        let (mut browser_ws, _) = connect_async(browser_req).await.unwrap();

        let mut cli_req = url.as_str().into_client_request().unwrap();
        cli_req.headers_mut().insert("Authorization", auth_hdr);
        let (mut cli_ws, _) = connect_async(cli_req).await.unwrap();

        let payload = r#"{"type":"curve:fit","analysisId":"ic50_4pl","id":"req-1"}"#;
        cli_ws
            .send(Message::Text(payload.into()))
            .await
            .unwrap();

        let received = tokio::time::timeout(Duration::from_secs(2), browser_ws.next())
            .await
            .expect("timed out waiting for broadcast")
            .expect("stream closed")
            .expect("ws error");

        assert_eq!(received.into_text().unwrap().as_str(), payload);

        // 8. Sender receives structured `ack` and NEVER receives its own broadcast echoed back.
        let ack_msg = tokio::time::timeout(Duration::from_secs(2), cli_ws.next())
            .await
            .expect("timed out waiting for ack")
            .expect("cli stream closed")
            .expect("cli ws error");
        let ack_json: serde_json::Value =
            serde_json::from_str(ack_msg.into_text().unwrap().as_str()).unwrap();
        assert_eq!(ack_json["type"], "ack");
        assert_eq!(ack_json["event"], "curve:fit");
        assert_eq!(ack_json["id"], "req-1");
        assert_eq!(ack_json["status"], "ok");

        let echo_check = tokio::time::timeout(Duration::from_millis(150), cli_ws.next()).await;
        assert!(
            echo_check.is_err(),
            "sender must NOT receive its own broadcast echoed back"
        );

        // 9. Clean shutdown cancels active client tasks immediately.
        bridge.shutdown();
        let closed = tokio::time::timeout(Duration::from_secs(2), browser_ws.next())
            .await
            .expect("active client must receive close/disconnect on shutdown");
        assert!(
            matches!(closed, None | Some(Ok(Message::Close(_))) | Some(Err(_))),
            "expected close on shutdown, got {closed:?}"
        );
    }

    #[tokio::test]
    async fn enforces_max_clients_cap_and_handshake_timeout() {
        let timeouts = WsTimeouts {
            handshake: Duration::from_millis(200),
            write: Duration::from_secs(2),
            read_idle: Duration::from_secs(30),
        };
        let mut bridge = WsBridgeHandle::start_inner(
            0,
            WsBridgeConfig {
                max_clients: 2,
                ..WsBridgeConfig::default()
            },
            timeouts,
        )
        .await
        .unwrap();
        let addr = bridge.addr();
        let url = bridge.status().url;
        let auth_hdr = HeaderValue::from_str(&format!("Bearer {}", bridge.handoff_token())).unwrap();
        let make_authed = || {
            let mut r = url.as_str().into_client_request().unwrap();
            r.headers_mut().insert("Authorization", auth_hdr.clone());
            r
        };

        // Open max_clients (2) valid authenticated WebSocket connections.
        let (mut c1, _) = connect_async(make_authed()).await.unwrap();
        let (mut c2, _) = connect_async(make_authed()).await.unwrap();

        // 3rd connection must be rejected due to cap.
        assert!(
            connect_async(make_authed()).await.is_err(),
            "connection exceeding max_clients cap must be rejected"
        );

        // Close one connection, then open 2 stalled TCP sockets (never complete WS handshake).
        // Because pre-handshake connections use a separate semaphore, they must NOT starve active
        // client slots for legitimate WebSocket clients.
        let _ = c1.close(None).await;
        drop(c1);
        tokio::time::sleep(Duration::from_millis(80)).await;

        let _stalled1 = TcpStream::connect(addr).await.unwrap();
        let _stalled2 = TcpStream::connect(addr).await.unwrap();

        // A valid client can immediately connect without being starved by stalled TCP sockets.
        let (mut c3, _) = connect_async(make_authed()).await.unwrap();
        assert_eq!(bridge.status().connected_clients, 2);

        bridge.shutdown();
        let _ = tokio::time::timeout(Duration::from_secs(2), c2.next()).await;
        let _ = tokio::time::timeout(Duration::from_secs(2), c3.next()).await;
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert_eq!(bridge.status().connected_clients, 0);
    }

    #[tokio::test]
    async fn authenticated_suite_handoff_writes_0600_runtime_file_strips_token_focuses_and_rejects_bad_tokens() {
        let dir = tempfile::tempdir().unwrap();
        let runtime_path = dir.path().join(".sigcurve").join("desktop-runtime.json");
        let focus_count = Arc::new(AtomicUsize::new(0));
        let focus_count_cb = Arc::clone(&focus_count);

        let token = generate_handoff_token();
        assert_eq!(token.len(), 64);
        assert!(token.chars().all(|c| c.is_ascii_hexdigit()));

        let mut bridge = WsBridgeHandle::start_with_config(
            0,
            WsBridgeConfig {
                max_clients: MAX_WS_CLIENTS,
                handoff_token: token.clone(),
                on_handoff_focus: Some(Arc::new(move || {
                    focus_count_cb.fetch_add(1, Ordering::SeqCst);
                })),
                runtime_file_path: Some(runtime_path.clone()),
            },
        )
        .await
        .unwrap();

        // 1. Runtime discovery file exists with exact schema and 0o600 Unix permissions.
        assert!(runtime_path.is_file());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&runtime_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600, "desktop-runtime.json MUST have 0600 permissions");
        }
        let rt_parsed: DesktopRuntimeFile =
            serde_json::from_str(&fs::read_to_string(&runtime_path).unwrap()).unwrap();
        assert_eq!(rt_parsed.version, env!("CARGO_PKG_VERSION"));
        assert_eq!(rt_parsed.pid, std::process::id());
        assert_eq!(rt_parsed.ws_url, bridge.status().url);
        assert_eq!(rt_parsed.handoff_token, token);

        // 2. Connect authenticated webview client + authenticated external FlowCyto sender client.
        let url = bridge.status().url;
        let auth_hdr = HeaderValue::from_str(&format!("Bearer {token}")).unwrap();
        let mut webview_req = format!("{url}/?token={token}").into_client_request().unwrap();
        webview_req
            .headers_mut()
            .insert("Origin", HeaderValue::from_static("tauri://localhost"));
        let (mut webview_ws, _) = connect_async(webview_req).await.unwrap();

        let mut sender_req = url.as_str().into_client_request().unwrap();
        sender_req.headers_mut().insert("Authorization", auth_hdr);
        let (mut sender_ws, _) = connect_async(sender_req).await.unwrap();

        // 3. Invalid token MUST return unauthorized ACK and MUST NOT broadcast or invoke focus.
        let bad_msg = serde_json::json!({
            "type": "suite_handoff",
            "token": "0000000000000000000000000000000000000000000000000000000000000000",
            "payload": { "handoffId": "evil-handoff" }
        });
        sender_ws
            .send(Message::Text(bad_msg.to_string().into()))
            .await
            .unwrap();
        let bad_ack_raw = tokio::time::timeout(Duration::from_secs(2), sender_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let bad_ack: serde_json::Value =
            serde_json::from_str(bad_ack_raw.into_text().unwrap().as_str()).unwrap();
        assert_eq!(bad_ack["type"], "suite_handoff_ack");
        assert_eq!(bad_ack["ok"], false);
        assert_eq!(bad_ack["error"], "unauthorized");
        assert_eq!(focus_count.load(Ordering::SeqCst), 0);

        // Missing token must also be rejected.
        let missing_tok_msg = serde_json::json!({
            "type": "suite_handoff",
            "payload": { "handoffId": "no-token" }
        });
        sender_ws
            .send(Message::Text(missing_tok_msg.to_string().into()))
            .await
            .unwrap();
        let missing_ack_raw = tokio::time::timeout(Duration::from_secs(2), sender_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let missing_ack: serde_json::Value =
            serde_json::from_str(missing_ack_raw.into_text().unwrap().as_str()).unwrap();
        assert_eq!(missing_ack["type"], "suite_handoff_ack");
        assert_eq!(missing_ack["ok"], false);
        assert_eq!(missing_ack["error"], "unauthorized");

        // Confirm nothing was broadcast to webview.
        assert!(
            tokio::time::timeout(Duration::from_millis(120), webview_ws.next())
                .await
                .is_err(),
            "unauthorized suite_handoff MUST NOT broadcast to webview"
        );

        // 4. Valid token -> sender gets ok ACK with handoffId, focus callback runs, webview gets token-stripped payload.
        let valid_msg = serde_json::json!({
            "type": "suite_handoff",
            "token": token,
            "payload": {
                "protocol": "sigcurve-handoff-v1",
                "sourceApp": "FlowCyto",
                "handoffId": "fc-live-42",
                "studyTitle": "CD69 Panel"
            }
        });
        sender_ws
            .send(Message::Text(valid_msg.to_string().into()))
            .await
            .unwrap();

        let ok_ack_raw = tokio::time::timeout(Duration::from_secs(2), sender_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let ok_ack: serde_json::Value =
            serde_json::from_str(ok_ack_raw.into_text().unwrap().as_str()).unwrap();
        assert_eq!(ok_ack["type"], "suite_handoff_ack");
        assert_eq!(ok_ack["ok"], true);
        assert_eq!(ok_ack["handoffId"], "fc-live-42");
        assert_eq!(focus_count.load(Ordering::SeqCst), 1);

        let fwd_raw = tokio::time::timeout(Duration::from_secs(2), webview_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let fwd_text = fwd_raw.into_text().unwrap();
        assert!(
            !fwd_text.contains(&token),
            "forwarded suite_handoff MUST strip handoff token"
        );
        let fwd_json: serde_json::Value = serde_json::from_str(fwd_text.as_str()).unwrap();
        assert_eq!(fwd_json["type"], "suite_handoff");
        assert!(fwd_json.get("token").is_none());
        assert_eq!(fwd_json["payload"]["handoffId"], "fc-live-42");

        // 5. Shutdown cleans up desktop-runtime.json automatically.
        bridge.shutdown();
        assert!(
            !runtime_path.exists(),
            "desktop-runtime.json must be cleaned up on shutdown"
        );
    }

    #[tokio::test]
    async fn rejects_json_type_confusion_and_non_string_type_without_broadcasting() {
        let focus_count = Arc::new(AtomicUsize::new(0));
        let focus_count_cb = Arc::clone(&focus_count);

        let token = generate_handoff_token();
        let mut bridge = WsBridgeHandle::start_with_config(
            0,
            WsBridgeConfig {
                max_clients: MAX_WS_CLIENTS,
                handoff_token: token,
                on_handoff_focus: Some(Arc::new(move || {
                    focus_count_cb.fetch_add(1, Ordering::SeqCst);
                })),
                runtime_file_path: None,
            },
        )
        .await
        .unwrap();

        let url = bridge.status().url;
        let auth_hdr = HeaderValue::from_str(&format!("Bearer {}", bridge.handoff_token())).unwrap();
        let mut webview_req = format!("{url}/?token={}", bridge.handoff_token())
            .into_client_request()
            .unwrap();
        webview_req
            .headers_mut()
            .insert("Origin", HeaderValue::from_static("tauri://localhost"));
        let (mut webview_ws, _) = connect_async(webview_req).await.unwrap();
        let mut attacker_req = url.as_str().into_client_request().unwrap();
        attacker_req.headers_mut().insert("Authorization", auth_hdr);
        let (mut attacker_ws, _) = connect_async(attacker_req).await.unwrap();

        // Non-string `"type"` exploits (including array type confusion `["suite_handoff"]`)
        // MUST be rejected with a structured error and NEVER broadcast.
        let invalid_type_frames = [
            r#"{"type":["suite_handoff"],"payload":{"protocol":"sigcurve-handoff-v1","handoffId":"pwn-1"}}"#,
            r#"{"type":123,"payload":{}}"#,
            r#"{"type":null,"payload":{}}"#,
            r#"{"type":{"nested":"suite_handoff"},"payload":{}}"#,
            r#"{"type":"","payload":{}}"#,
            r#"{"type":"   ","payload":{}}"#,
            r#"{"payload":{"missing":"type"}}"#,
            r#"["suite_handoff"]"#,
        ];

        for frame in invalid_type_frames {
            attacker_ws
                .send(Message::Text(frame.into()))
                .await
                .unwrap();
            let resp_raw = tokio::time::timeout(Duration::from_secs(2), attacker_ws.next())
                .await
                .expect("expected error reply for invalid type frame")
                .expect("stream closed")
                .expect("ws error");
            let resp_json: serde_json::Value =
                serde_json::from_str(resp_raw.into_text().unwrap().as_str()).unwrap();
            assert_eq!(
                resp_json["type"], "error",
                "frame '{frame}' must be rejected with type=error, got {resp_json}"
            );
            assert_eq!(resp_json["status"], "error");
        }

        // Case/whitespace variants of `"suite_handoff"` without a valid token MUST fail auth
        // and NEVER broadcast.
        for sneaky_handoff in [
            r#"{"type":" suite_handoff ","payload":{"handoffId":"ws-pad"}}"#,
            r#"{"type":"SUITE_HANDOFF","payload":{"handoffId":"upper"}}"#,
        ] {
            attacker_ws
                .send(Message::Text(sneaky_handoff.into()))
                .await
                .unwrap();
            let resp_raw = tokio::time::timeout(Duration::from_secs(2), attacker_ws.next())
                .await
                .expect("expected unauthorized ack for sneaky handoff")
                .expect("stream closed")
                .expect("ws error");
            let resp_json: serde_json::Value =
                serde_json::from_str(resp_raw.into_text().unwrap().as_str()).unwrap();
            assert_eq!(resp_json["type"], "suite_handoff_ack");
            assert_eq!(resp_json["ok"], false);
            assert_eq!(resp_json["error"], "unauthorized");
        }

        assert_eq!(
            focus_count.load(Ordering::SeqCst),
            0,
            "focus callback must never run on rejected frames"
        );
        assert!(
            tokio::time::timeout(Duration::from_millis(150), webview_ws.next())
                .await
                .is_err(),
            "rejected non-string/type-confused frames MUST NEVER be broadcast to webview"
        );

        bridge.shutdown();
    }

    #[test]
    fn sc_p1_5_generate_handoff_token_produces_unique_64_hex_csprng_tokens() {
        let mut seen = std::collections::HashSet::new();
        for _ in 0..32 {
            let tok = generate_handoff_token();
            assert_eq!(tok.len(), 64);
            assert!(tok.chars().all(|c| c.is_ascii_hexdigit()));
            assert!(seen.insert(tok), "CSPRNG handoff token collided");
        }
    }

    #[test]
    fn osi_live_v2_loopback_url_validator_and_jcs_hmac_verification() {
        assert!(is_loopback_osi_url("ws://127.0.0.1:47841"));
        assert!(is_loopback_osi_url("ws://127.0.0.1:47851"));
        assert!(is_loopback_osi_url("ws://localhost:47841/osi-live-v2"));
        assert!(is_loopback_osi_url("ws://[::1]:47851"));
        assert!(is_loopback_osi_url("https://127.0.0.1:47841"));

        for bad in [
            "",
            "ws://192.168.1.10:47841",
            "ws://evil.example:47841",
            "ws://0177.0.0.1:47841",
            "ws://2130706433:47841",
            "ws://127.1:47841",
            "ws://localhost.:47841",
            "ws://[::ffff:127.0.0.1]:47841",
            "ws://user@127.0.0.1:47841",
            "ws://127.0.0.1:0",
            "file:///tmp/test",
            "ws://127.0.0.1:47841\n",
        ] {
            assert!(!is_loopback_osi_url(bad), "URL '{bad}' MUST be rejected");
        }

        // JCS canonical JSON matches JS `JSON.stringify` (sorted keys + integer floats without `.0`)
        let sample = serde_json::json!({
            "z": 1.0,
            "a": -0.0,
            "nested": { "b": 2.5, "a": 100.0 }
        });
        assert_eq!(
            canonical_json_jcs(&sample).unwrap(),
            r#"{"a":0,"nested":{"a":100,"b":2.5},"z":1}"#
        );

        let secret = b"pixelogy-sigcurve-test-hmac-secret-32b";
        let now_ms = parse_rfc3339_to_epoch_ms("2027-01-01T12:00:00.000Z").unwrap();
        let unsigned = serde_json::json!({
            "protocol": OSI_LIVE_V2_PROTOCOL,
            "envelopeId": "osi_test_env_1",
            "sourceApp": "pixelogy",
            "targetApp": "sigcurve",
            "messageType": "sigcurve.superplot_sync.v2",
            "sentAtIso": "2027-01-01T12:00:00.000Z",
            "nonce": "nonce_abcdef0123456789_xyz",
            "payload": {
                "kind": "sigcurve.superplot_sync.v2",
                "studyId": "study-1",
                "value": 12.0
            }
        });
        let signed = sign_osi_live_v2_envelope(&unsigned, secret).unwrap();
        assert_eq!(
            signed["hmacSha256"],
            "a2c5fc5705bb35e5d9bd1e89411a9704c7f4254fc562f8a6e18f835e00f8dcad",
            "Rust HMAC-SHA256 MUST match TypeScript/Pixelogy RFC 8785 digest byte-for-byte"
        );
        let cache = OsiReplayCache::default();

        // 1. Tampered payload fails HMAC and MUST NOT poison replay cache
        let mut tampered = signed.clone();
        tampered["payload"]["value"] = serde_json::json!(99.0);
        let err = verify_osi_live_v2_envelope(&tampered, secret, Some(&cache), now_ms, Some("sigcurve"))
            .unwrap_err();
        assert_eq!(err.code, "OSI_INVALID_SIGNATURE");

        // 2. Valid envelope passes after failed tampered attempt
        let ok = verify_osi_live_v2_envelope(&signed, secret, Some(&cache), now_ms, Some("sigcurve"))
            .unwrap();
        assert_eq!(ok.envelope_id, "osi_test_env_1");
        assert_eq!(ok.source_app, "pixelogy");
        assert_eq!(ok.target_app, "sigcurve");

        // 3. Replaying same signed envelope is blocked
        let replay_err =
            verify_osi_live_v2_envelope(&signed, secret, Some(&cache), now_ms + 1_000, Some("sigcurve"))
                .unwrap_err();
        assert_eq!(replay_err.code, "OSI_REPLAY_DETECTED");

        // 4. Expired & future timestamps rejected
        let expired_err = verify_osi_live_v2_envelope(
            &signed,
            secret,
            None,
            now_ms + DEFAULT_OSI_MAX_AGE_MS + 1_000,
            Some("sigcurve"),
        )
        .unwrap_err();
        assert_eq!(expired_err.code, "OSI_EXPIRED_ENVELOPE");

        let future_err = verify_osi_live_v2_envelope(
            &signed,
            secret,
            None,
            now_ms - DEFAULT_OSI_MAX_FUTURE_SKEW_MS - 1_000,
            Some("sigcurve"),
        )
        .unwrap_err();
        assert_eq!(future_err.code, "OSI_FUTURE_TIMESTAMP");

        // 5. Weak secret rejected
        let weak_err = verify_osi_live_v2_envelope(&signed, b"short", None, now_ms, None).unwrap_err();
        assert_eq!(weak_err.code, "OSI_WEAK_SECRET");
    }

    #[tokio::test]
    async fn live_ws_bridge_verifies_osi_live_v2_envelopes_blocks_replays_and_keeps_legacy_suite_handoff() {
        let focus_count = Arc::new(AtomicUsize::new(0));
        let focus_count_cb = Arc::clone(&focus_count);
        let token = generate_handoff_token();

        let mut bridge = WsBridgeHandle::start_with_config(
            0,
            WsBridgeConfig {
                max_clients: MAX_WS_CLIENTS,
                handoff_token: token.clone(),
                on_handoff_focus: Some(Arc::new(move || {
                    focus_count_cb.fetch_add(1, Ordering::SeqCst);
                })),
                runtime_file_path: None,
            },
        )
        .await
        .unwrap();

        let url = bridge.status().url;
        let auth_hdr = HeaderValue::from_str(&format!("Bearer {token}")).unwrap();

        let mut webview_req = format!("{url}/?token={token}").into_client_request().unwrap();
        webview_req
            .headers_mut()
            .insert("Origin", HeaderValue::from_static("tauri://localhost"));
        let (mut webview_ws, _) = connect_async(webview_req).await.unwrap();

        let mut pixelogy_req = url.as_str().into_client_request().unwrap();
        pixelogy_req.headers_mut().insert("Authorization", auth_hdr);
        let (mut pixelogy_ws, _) = connect_async(pixelogy_req).await.unwrap();

        // Build current UTC ISO timestamp matching Rust system clock
        let now_secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64;
        let z = now_secs.div_euclid(86_400) + 719_468;
        let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
        let doe = z - era * 146_097;
        let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
        let y = yoe + era * 400;
        let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
        let mp = (5 * doy + 2) / 153;
        let d = doy - (153 * mp + 2) / 5 + 1;
        let m = mp + if mp < 10 { 3 } else { -9 };
        let year = y + if m <= 2 { 1 } else { 0 };
        let sec_of_day = now_secs.rem_euclid(86_400);
        let hh = sec_of_day / 3600;
        let mm = (sec_of_day % 3600) / 60;
        let ss = sec_of_day % 60;
        let now_iso = format!("{year:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}.000Z");

        let unsigned_env = serde_json::json!({
            "protocol": OSI_LIVE_V2_PROTOCOL,
            "envelopeId": "osi_live_ws_01",
            "sourceApp": "pixelogy",
            "targetApp": "sigcurve",
            "messageType": "sigcurve.dose_response_sync.v2",
            "sentAtIso": now_iso,
            "nonce": "ws_nonce_0123456789abcdef_1",
            "payload": {
                "kind": "sigcurve.dose_response_sync.v2",
                "studyId": "cp-plate-01",
                "compoundId": "cmp-01",
                "compoundName": "Staurosporine"
            }
        });
        let signed_env = sign_osi_live_v2_envelope(&unsigned_env, token.as_bytes()).unwrap();

        // 1. Tampered envelope MUST be rejected with OSI_INVALID_SIGNATURE and never forwarded
        let mut tampered_env = signed_env.clone();
        tampered_env["payload"]["compoundName"] = serde_json::json!("TamperedDrug");
        pixelogy_ws
            .send(Message::Text(
                serde_json::json!({ "type": "osi_live_v2", "envelope": tampered_env })
                    .to_string()
                    .into(),
            ))
            .await
            .unwrap();
        let bad_ack_raw = tokio::time::timeout(Duration::from_secs(2), pixelogy_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let bad_ack: serde_json::Value =
            serde_json::from_str(bad_ack_raw.into_text().unwrap().as_str()).unwrap();
        assert_eq!(bad_ack["type"], "osi_live_v2_ack");
        assert_eq!(bad_ack["ok"], false);
        assert_eq!(bad_ack["error"], "OSI_INVALID_SIGNATURE");
        assert_eq!(focus_count.load(Ordering::SeqCst), 0);

        // 2. Valid wrapped `osi_live_v2` envelope succeeds, focuses window, and forwards to webview
        pixelogy_ws
            .send(Message::Text(
                serde_json::json!({ "type": "osi_live_v2", "envelope": signed_env })
                    .to_string()
                    .into(),
            ))
            .await
            .unwrap();
        let ok_ack_raw = tokio::time::timeout(Duration::from_secs(2), pixelogy_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let ok_ack: serde_json::Value =
            serde_json::from_str(ok_ack_raw.into_text().unwrap().as_str()).unwrap();
        assert_eq!(ok_ack["type"], "osi_live_v2_ack");
        assert_eq!(ok_ack["ok"], true);
        assert_eq!(ok_ack["envelopeId"], "osi_live_ws_01");
        assert_eq!(ok_ack["messageType"], "sigcurve.dose_response_sync.v2");
        assert_eq!(focus_count.load(Ordering::SeqCst), 1);

        let fwd_raw = tokio::time::timeout(Duration::from_secs(2), webview_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let fwd_json: serde_json::Value =
            serde_json::from_str(fwd_raw.into_text().unwrap().as_str()).unwrap();
        assert_eq!(fwd_json["type"], "osi_live_v2");
        assert_eq!(fwd_json["envelope"]["envelopeId"], "osi_live_ws_01");

        // 3. Replaying the same envelope MUST fail with OSI_REPLAY_DETECTED
        pixelogy_ws
            .send(Message::Text(
                serde_json::json!({ "type": "osi_live_v2", "envelope": signed_env })
                    .to_string()
                    .into(),
            ))
            .await
            .unwrap();
        let replay_ack_raw = tokio::time::timeout(Duration::from_secs(2), pixelogy_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let replay_ack: serde_json::Value =
            serde_json::from_str(replay_ack_raw.into_text().unwrap().as_str()).unwrap();
        assert_eq!(replay_ack["type"], "osi_live_v2_ack");
        assert_eq!(replay_ack["ok"], false);
        assert_eq!(replay_ack["error"], "OSI_REPLAY_DETECTED");
        assert_eq!(focus_count.load(Ordering::SeqCst), 1);

        // 4. Raw signed `osi-live-v2` envelope (without wrapper `type`) also succeeds with a new nonce
        let mut raw_unsigned = unsigned_env.clone();
        raw_unsigned["envelopeId"] = serde_json::json!("osi_live_ws_02");
        raw_unsigned["nonce"] = serde_json::json!("ws_nonce_0123456789abcdef_2");
        let raw_signed = sign_osi_live_v2_envelope(&raw_unsigned, token.as_bytes()).unwrap();
        pixelogy_ws
            .send(Message::Text(raw_signed.to_string().into()))
            .await
            .unwrap();
        let raw_ack_raw = tokio::time::timeout(Duration::from_secs(2), pixelogy_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let raw_ack: serde_json::Value =
            serde_json::from_str(raw_ack_raw.into_text().unwrap().as_str()).unwrap();
        assert_eq!(raw_ack["type"], "osi_live_v2_ack");
        assert_eq!(raw_ack["ok"], true);
        assert_eq!(raw_ack["envelopeId"], "osi_live_ws_02");
        assert_eq!(focus_count.load(Ordering::SeqCst), 2);

        let raw_fwd_raw = tokio::time::timeout(Duration::from_secs(2), webview_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let raw_fwd_json: serde_json::Value =
            serde_json::from_str(raw_fwd_raw.into_text().unwrap().as_str()).unwrap();
        assert_eq!(raw_fwd_json["type"], "osi_live_v2");
        assert_eq!(raw_fwd_json["envelope"]["envelopeId"], "osi_live_ws_02");

        // 5. Legacy `suite_handoff` fallback continues working seamlessly alongside `osi-live-v2`
        pixelogy_ws
            .send(Message::Text(
                serde_json::json!({
                    "type": "suite_handoff",
                    "token": token,
                    "payload": {
                        "protocol": "sigcurve-handoff-v1",
                        "sourceApp": "FlowCyto",
                        "handoffId": "legacy-still-works"
                    }
                })
                .to_string()
                .into(),
            ))
            .await
            .unwrap();
        let legacy_ack_raw = tokio::time::timeout(Duration::from_secs(2), pixelogy_ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let legacy_ack: serde_json::Value =
            serde_json::from_str(legacy_ack_raw.into_text().unwrap().as_str()).unwrap();
        assert_eq!(legacy_ack["type"], "suite_handoff_ack");
        assert_eq!(legacy_ack["ok"], true);
        assert_eq!(legacy_ack["handoffId"], "legacy-still-works");

        bridge.shutdown();
    }
}
