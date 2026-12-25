//! Mobile-safe Rust Multi-ELN & Local/BYOK LLM integration proxy with strict offline privacy mode.
//! Uses `reqwest` with `rustls-tls` exclusively (zero OpenSSL / native-tls on iOS).

use base64::Engine;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

pub const ALLOWED_NOTION_HOST: &str = "api.notion.com";
pub const ALLOWED_BENCHLING_SUFFIX: &str = ".benchling.com";
pub const ALLOWED_OLLAMA_HOST: &str = "127.0.0.1";
pub const ALLOWED_OLLAMA_PORT: u16 = 11434;
pub const ALLOWED_ANTHROPIC_HOST: &str = "api.anthropic.com";
pub const ALLOWED_OPENAI_HOST: &str = "api.openai.com";
pub const ALLOWED_GEMINI_HOST: &str = "generativelanguage.googleapis.com";
pub const MAX_PROXY_REDIRECTS: usize = 5;
pub const MAX_PROXY_REQUEST_BYTES: usize = 16 * 1024 * 1024; // 16 MiB
pub const MAX_PROXY_RESPONSE_BYTES: usize = 64 * 1024 * 1024; // 64 MiB

const ALLOWED_HTTP_METHODS: &[&str] = &["GET", "POST", "PATCH", "PUT", "DELETE", "HEAD"];

const FORBIDDEN_PROXY_HEADERS: &[&str] = &[
    "host",
    "content-length",
    "connection",
    "keep-alive",
    "transfer-encoding",
    "te",
    "trailer",
    "upgrade",
    "proxy-connection",
    "proxy-authenticate",
    "proxy-authorization",
    "x-forwarded-for",
    "x-forwarded-host",
    "forwarded",
];

const SENSITIVE_CREDENTIAL_HEADERS: &[&str] = &[
    "authorization",
    "proxy-authorization",
    "cookie",
    "x-api-key",
    "x-goog-api-key",
    "anthropic-api-key",
    "api-key",
    "x-auth-token",
];

const RESERVED_BENCHLING_TENANTS: &[&str] = &["localhost", "127", "0", "api", "www"];

const FORBIDDEN_ELABFTW_HOST_SUFFIXES: &[&str] = &[
    ".localhost",
    ".local",
    ".localdomain",
    ".internal",
    ".arpa",
    ".home.arpa",
    ".intranet",
    ".lan",
    ".corp",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ElnProvider {
    Notion,
    Benchling,
    #[serde(alias = "elab_ftw", alias = "elab-ftw")]
    ElabFtw,
}

impl ElnProvider {
    pub fn display_name(self) -> &'static str {
        match self {
            ElnProvider::Notion => "Notion",
            ElnProvider::Benchling => "Benchling",
            ElnProvider::ElabFtw => "eLabFTW",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LlmProvider {
    Ollama,
    #[serde(alias = "claude")]
    Anthropic,
    #[serde(alias = "open_ai", alias = "open-ai")]
    OpenAi,
    #[serde(alias = "google", alias = "google_gemini")]
    Gemini,
}

impl LlmProvider {
    pub fn display_name(self) -> &'static str {
        match self {
            LlmProvider::Ollama => "Ollama (local loopback)",
            LlmProvider::Anthropic => "Anthropic",
            LlmProvider::OpenAi => "OpenAI",
            LlmProvider::Gemini => "Google Gemini",
        }
    }

    pub fn is_local_only(self) -> bool {
        matches!(self, LlmProvider::Ollama)
    }

    pub fn allowed_cloud_host(self) -> Option<&'static str> {
        match self {
            LlmProvider::Ollama => None,
            LlmProvider::Anthropic => Some(ALLOWED_ANTHROPIC_HOST),
            LlmProvider::OpenAi => Some(ALLOWED_OPENAI_HOST),
            LlmProvider::Gemini => Some(ALLOWED_GEMINI_HOST),
        }
    }
}

pub struct IntegrationState {
    client: reqwest::Client,
    ollama_client: reqwest::Client,
    strict_offline: AtomicBool,
    approved_elabftw_base_url: Mutex<Option<url::Url>>,
}

impl Default for IntegrationState {
    fn default() -> Self {
        Self::new()
    }
}

struct PublicOnlyDnsResolver;

impl reqwest::dns::Resolve for PublicOnlyDnsResolver {
    fn resolve(&self, name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        let host = name.as_str().to_string();
        Box::pin(async move {
            let validated = resolve_public_dns_addrs(&host, 0)
                .await
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::PermissionDenied, e))?;
            let iter: reqwest::dns::Addrs = Box::new(validated.into_iter());
            Ok(iter)
        })
    }
}

pub fn redact_secrets(input: &str) -> String {
    if input.is_empty() {
        return String::new();
    }

    fn is_token_char(c: char) -> bool {
        c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '~' | '+' | '/' | '=')
    }

    fn redact_prefixed_tokens(
        text: &str,
        prefix: &str,
        min_tail_len: usize,
        keep_prefix: bool,
    ) -> String {
        let mut out = String::with_capacity(text.len());
        let bytes = text.as_bytes();
        let pbytes = prefix.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            let matches_ci = if keep_prefix {
                i + pbytes.len() <= bytes.len()
                    && bytes[i..i + pbytes.len()].eq_ignore_ascii_case(pbytes)
                    && (i == 0 || !(bytes[i - 1] as char).is_ascii_alphanumeric())
            } else if prefix == "sk-" {
                i + pbytes.len() <= bytes.len()
                    && &bytes[i..i + pbytes.len()] == pbytes
                    && (i == 0 || !(bytes[i - 1] as char).is_ascii_alphanumeric())
            } else {
                i + pbytes.len() <= bytes.len() && &bytes[i..i + pbytes.len()] == pbytes
            };

            if matches_ci {
                let mut j = i + pbytes.len();
                if keep_prefix {
                    while j < bytes.len() && (bytes[j] == b' ' || bytes[j] == b'\t') {
                        j += 1;
                    }
                }
                let tok_start = j;
                while j < bytes.len() && is_token_char(bytes[j] as char) {
                    j += 1;
                }
                if j - tok_start >= min_tail_len {
                    if keep_prefix {
                        out.push_str(&text[i..i + pbytes.len()]);
                        out.push_str(" [REDACTED]");
                    } else {
                        out.push_str("[REDACTED]");
                    }
                    i = j;
                    continue;
                }
            }
            let ch = text[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        out
    }

    fn redact_kv_secrets(text: &str) -> String {
        let mut out = text.to_string();
        for key in [
            "api_key",
            "apikey",
            "access_token",
            "refresh_token",
            "client_secret",
            "token",
            "key",
        ] {
            let mut rebuilt = String::with_capacity(out.len());
            let lower = out.to_ascii_lowercase();
            let needle = format!("{key}=");
            let mut pos = 0;
            while let Some(rel) = lower[pos..].find(&needle) {
                let idx = pos + rel;
                let valid_boundary = if key == "key" || key == "token" {
                    idx > 0 && matches!(out.as_bytes()[idx - 1], b'?' | b'&')
                } else {
                    idx == 0 || !(out.as_bytes()[idx - 1] as char).is_ascii_alphanumeric()
                };
                if !valid_boundary {
                    rebuilt.push_str(&out[pos..idx + needle.len()]);
                    pos = idx + needle.len();
                    continue;
                }
                rebuilt.push_str(&out[pos..idx + needle.len()]);
                let val_start = idx + needle.len();
                let mut val_end = val_start;
                let ob = out.as_bytes();
                while val_end < ob.len()
                    && !matches!(
                        ob[val_end],
                        b'&' | b' ' | b'\t' | b'\r' | b'\n' | b'"' | b'\'' | b'<' | b'>'
                    )
                {
                    val_end += 1;
                }
                if val_end > val_start {
                    rebuilt.push_str("[REDACTED]");
                    pos = val_end;
                } else {
                    pos = val_start;
                }
            }
            rebuilt.push_str(&out[pos..]);
            out = rebuilt;
        }
        out
    }

    let mut s = input.to_string();
    s = redact_prefixed_tokens(&s, "Bearer", 6, true);
    s = redact_prefixed_tokens(&s, "Basic", 6, true);
    s = redact_prefixed_tokens(&s, "sk-ant-", 8, false);
    s = redact_prefixed_tokens(&s, "sk-", 12, false);
    s = redact_prefixed_tokens(&s, "AIza", 16, false);
    s = redact_prefixed_tokens(&s, "ntn_", 8, false);
    s = redact_prefixed_tokens(&s, "secret_", 8, false);
    s = redact_prefixed_tokens(&s, "ya29.", 8, false);
    s = redact_prefixed_tokens(&s, "1//", 16, false);
    s = redact_kv_secrets(&s);
    s
}

impl IntegrationState {
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::none())
            .dns_resolver(std::sync::Arc::new(PublicOnlyDnsResolver))
            .build()
            .expect("failed to build hardened rustls reqwest client");
        let ollama_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(180))
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("failed to build hardened loopback Ollama reqwest client");
        Self {
            client,
            ollama_client,
            strict_offline: AtomicBool::new(true),
            approved_elabftw_base_url: Mutex::new(None),
        }
    }

    pub fn is_strict_offline(&self) -> bool {
        self.strict_offline.load(Ordering::SeqCst)
    }

    pub fn set_strict_offline(&self, enabled: bool) -> bool {
        self.strict_offline.store(enabled, Ordering::SeqCst);
        enabled
    }

    pub fn approved_elabftw_base_url(&self) -> Option<url::Url> {
        self.approved_elabftw_base_url
            .lock()
            .ok()
            .and_then(|g| g.clone())
    }

    pub fn client(&self) -> &reqwest::Client {
        &self.client
    }

    pub fn ollama_client(&self) -> &reqwest::Client {
        &self.ollama_client
    }
}

pub fn is_disallowed_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _d] = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || ip.is_multicast()
        || a == 0
        || (a == 100 && (64..=127).contains(&b))
        || (a == 192 && b == 0 && c == 0)
        || (a == 198 && (b == 18 || b == 19))
        || a >= 240
}

pub fn is_disallowed_ipv6(ip: Ipv6Addr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return true;
    }
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_disallowed_ipv4(mapped);
    }
    let segs = ip.segments();
    if segs[0..6] == [0, 0, 0, 0, 0, 0] {
        let v4 = Ipv4Addr::new(
            (segs[6] >> 8) as u8,
            (segs[6] & 0xff) as u8,
            (segs[7] >> 8) as u8,
            (segs[7] & 0xff) as u8,
        );
        return is_disallowed_ipv4(v4);
    }
    if segs[0] == 0x0064 && segs[1] == 0xff9b && segs[2..6] == [0, 0, 0, 0] {
        let v4 = Ipv4Addr::new(
            (segs[6] >> 8) as u8,
            (segs[6] & 0xff) as u8,
            (segs[7] >> 8) as u8,
            (segs[7] & 0xff) as u8,
        );
        return is_disallowed_ipv4(v4);
    }
    if (segs[0] & 0xfe00) == 0xfc00
        || (segs[0] & 0xffc0) == 0xfe80
        || (segs[0] & 0xffc0) == 0xfec0
        || (segs[0] == 0x2001 && segs[1] == 0x0db8)
    {
        return true;
    }
    false
}

pub fn is_disallowed_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_disallowed_ipv4(v4),
        IpAddr::V6(v6) => is_disallowed_ipv6(v6),
    }
}

fn parse_strict_https_443_url(raw_url: &str, label: &str) -> Result<url::Url, String> {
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

    let parsed = url::Url::parse(trimmed)
        .map_err(|e| format!("Invalid {label} URL '{trimmed}': {e}"))?;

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
            "HTTPS proxy port {port} is not permitted (only default port 443 is allowed)"
        )),
    }
}

fn is_valid_dns_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= 63
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

fn is_same_https_origin(a: &url::Url, b: &url::Url) -> bool {
    a.scheme() == "https"
        && b.scheme() == "https"
        && a.port_or_known_default() == Some(443)
        && b.port_or_known_default() == Some(443)
        && a.host_str()
            .zip(b.host_str())
            .map(|(ha, hb)| ha.eq_ignore_ascii_case(hb))
            .unwrap_or(false)
}

fn raw_path_has_encoded_traversal(raw_url: &str) -> bool {
    let path_part = raw_url.split(['?', '#']).next().unwrap_or(raw_url);
    let lower = path_part.to_ascii_lowercase();
    lower.contains("%2e") || lower.contains("%2f..") || lower.contains("..%2f") || lower.contains("%5c")
}

pub fn validate_notion_url(raw_url: &str) -> Result<url::Url, String> {
    let parsed = parse_strict_https_443_url(raw_url, "Notion proxy")?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "Notion proxy URL is missing a host".to_string())?
        .to_ascii_lowercase();
    if host != ALLOWED_NOTION_HOST {
        return Err(format!(
            "Host '{host}' is not allowed: SigCurve proxy is strictly allowlisted only to '{ALLOWED_NOTION_HOST}'"
        ));
    }
    Ok(parsed)
}

pub fn validate_benchling_url(raw_url: &str) -> Result<url::Url, String> {
    let parsed = parse_strict_https_443_url(raw_url, "Benchling proxy")?;
    let host_domain = match parsed.host() {
        Some(url::Host::Domain(d)) => d.to_ascii_lowercase(),
        Some(url::Host::Ipv4(ip)) => {
            return Err(format!(
                "Benchling proxy rejects raw IPv4 host '{ip}': expected https://<tenant>.benchling.com"
            ));
        }
        Some(url::Host::Ipv6(ip)) => {
            return Err(format!(
                "Benchling proxy rejects raw IPv6 host '{ip}': expected https://<tenant>.benchling.com"
            ));
        }
        None => return Err("Benchling proxy URL is missing a host".to_string()),
    };
    if host_domain.ends_with('.') {
        return Err(format!("Benchling proxy rejects trailing-dot host '{host_domain}'"));
    }
    let Some(tenant) = host_domain.strip_suffix(ALLOWED_BENCHLING_SUFFIX) else {
        return Err(format!(
            "Host '{host_domain}' is not allowed: Benchling proxy strictly requires https://<tenant>{ALLOWED_BENCHLING_SUFFIX}"
        ));
    };
    if tenant.is_empty() || tenant.contains('.') || !is_valid_dns_label(tenant) {
        return Err(format!(
            "Invalid Benchling tenant subdomain '{tenant}': expected a single valid DNS label before '{ALLOWED_BENCHLING_SUFFIX}'"
        ));
    }
    if RESERVED_BENCHLING_TENANTS.contains(&tenant) || tenant.starts_with("127") {
        return Err(format!(
            "Reserved or unsafe Benchling tenant subdomain '{tenant}' is blocked"
        ));
    }
    Ok(parsed)
}

pub fn validate_elabftw_base_url(raw_base: &str) -> Result<url::Url, String> {
    let parsed = parse_strict_https_443_url(raw_base, "eLabFTW base")?;
    if parsed.query().is_some() || parsed.fragment().is_some() {
        return Err("eLabFTW approved base URL must not contain query parameters or fragments".to_string());
    }
    if raw_path_has_encoded_traversal(raw_base) {
        return Err("eLabFTW approved base URL must not contain encoded path traversal sequences".to_string());
    }
    let host_domain = match parsed.host() {
        Some(url::Host::Domain(d)) => d.to_ascii_lowercase(),
        Some(url::Host::Ipv4(ip)) => {
            return Err(format!(
                "Blocked eLabFTW raw IPv4 host '{ip}': a verified public HTTPS domain is required"
            ));
        }
        Some(url::Host::Ipv6(ip)) => {
            return Err(format!(
                "Blocked eLabFTW raw IPv6 host '{ip}': a verified public HTTPS domain is required"
            ));
        }
        None => return Err("eLabFTW base URL is missing a host".to_string()),
    };
    if host_domain.ends_with('.') || host_domain == "localhost" {
        return Err(format!("Blocked unsafe eLabFTW host '{host_domain}'"));
    }
    for suffix in FORBIDDEN_ELABFTW_HOST_SUFFIXES {
        if host_domain.ends_with(suffix) {
            return Err(format!(
                "Blocked private/local eLabFTW domain '{host_domain}' (forbidden suffix '{suffix}')"
            ));
        }
    }
    if let Ok(ip) = host_domain.parse::<IpAddr>() {
        return Err(format!(
            "Blocked raw IP address '{ip}' as eLabFTW base URL: public DNS domain required"
        ));
    }
    let labels: Vec<&str> = host_domain.split('.').collect();
    if labels.len() < 2 || labels.iter().any(|lbl| !is_valid_dns_label(lbl)) {
        return Err(format!(
            "Invalid eLabFTW domain '{host_domain}': expected a valid multi-label public DNS hostname"
        ));
    }
    let tld = labels.last().copied().unwrap_or("");
    if tld.len() < 2 || !tld.bytes().all(|b| b.is_ascii_alphabetic()) {
        return Err(format!("Invalid eLabFTW top-level domain '{tld}' in '{host_domain}'"));
    }
    Ok(parsed)
}

pub fn validate_elabftw_url(raw_url: &str, approved_base: &url::Url) -> Result<url::Url, String> {
    if raw_path_has_encoded_traversal(raw_url) {
        return Err("Blocked encoded path traversal sequence in eLabFTW request URL".to_string());
    }
    let parsed = parse_strict_https_443_url(raw_url, "eLabFTW proxy")?;
    if !is_same_https_origin(&parsed, approved_base) {
        return Err(format!(
            "Blocked cross-origin eLabFTW request to '{}': must strictly match approved origin '{}'",
            parsed.origin().ascii_serialization(),
            approved_base.origin().ascii_serialization()
        ));
    }
    let base_prefix = approved_base.path().trim_end_matches('/');
    if !base_prefix.is_empty() {
        let req_path = parsed.path();
        let within_prefix =
            req_path == base_prefix || req_path.starts_with(&format!("{base_prefix}/"));
        if !within_prefix {
            return Err(format!(
                "Blocked eLabFTW request path '{req_path}': escapes approved base path prefix '{base_prefix}'"
            ));
        }
    }
    Ok(parsed)
}

pub fn validate_eln_url(
    provider: ElnProvider,
    raw_url: &str,
    approved_base: Option<&url::Url>,
) -> Result<url::Url, String> {
    match provider {
        ElnProvider::Notion => validate_notion_url(raw_url),
        ElnProvider::Benchling => validate_benchling_url(raw_url),
        ElnProvider::ElabFtw => {
            let base = approved_base.ok_or_else(|| {
                "eLabFTW proxy requires an explicit user-approved HTTPS base URL".to_string()
            })?;
            validate_elabftw_url(raw_url, base)
        }
    }
}

pub fn validate_eln_redirect(
    provider: ElnProvider,
    current: &url::Url,
    next: &url::Url,
    approved_base: Option<&url::Url>,
) -> Result<(), String> {
    if current.scheme() == "https" && next.scheme() != "https" {
        return Err(format!(
            "Blocked insecure HTTPS-to-{} redirect downgrade to '{next}'",
            next.scheme()
        ));
    }
    if !is_same_https_origin(current, next) {
        return Err(format!(
            "Blocked cross-origin {} redirect from '{}' to '{}'",
            provider.display_name(),
            current.origin().ascii_serialization(),
            next.origin().ascii_serialization()
        ));
    }
    validate_eln_url(provider, next.as_str(), approved_base).map(|_| ())
}

pub fn strip_sensitive_headers_for_redirect(
    current: &url::Url,
    next: &url::Url,
    headers: &mut Vec<(HeaderName, HeaderValue)>,
) {
    if !is_same_https_origin(current, next) {
        headers.retain(|(name, _)| !SENSITIVE_CREDENTIAL_HEADERS.contains(&name.as_str()));
    }
}

async fn resolve_public_dns_addrs(host: &str, port: u16) -> Result<Vec<std::net::SocketAddr>, String> {
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("DNS resolution failed for '{host}': {e}"))?;
    let mut validated = Vec::new();
    for addr in addrs {
        if is_disallowed_ip(addr.ip()) {
            return Err(format!(
                "Blocked DNS resolution of '{host}' to private/loopback/reserved IP '{}'",
                addr.ip()
            ));
        }
        validated.push(addr);
    }
    if validated.is_empty() {
        return Err(format!("DNS resolution returned no addresses for '{host}'"));
    }
    Ok(validated)
}

async fn verify_dns_not_private(host: &str, port: u16) -> Result<(), String> {
    let _ = resolve_public_dns_addrs(host, port).await?;
    Ok(())
}

pub fn validate_http_method(raw_method: &str) -> Result<reqwest::Method, String> {
    let upper = raw_method.trim().to_ascii_uppercase();
    if !ALLOWED_HTTP_METHODS.contains(&upper.as_str()) {
        return Err(format!("Unsupported HTTP method '{raw_method}' for API proxy"));
    }
    reqwest::Method::from_bytes(upper.as_bytes())
        .map_err(|_| format!("Invalid HTTP method '{raw_method}'"))
}

pub fn validate_and_collect_headers(
    headers: Option<HashMap<String, String>>,
) -> Result<Vec<(HeaderName, HeaderValue)>, String> {
    let mut out = Vec::new();
    let Some(map) = headers else {
        return Ok(out);
    };
    for (k, v) in map {
        let lower = k.trim().to_ascii_lowercase();
        if FORBIDDEN_PROXY_HEADERS.contains(&lower.as_str()) {
            return Err(format!(
                "Forbidden or hop-by-hop request header '{k}' is not permitted"
            ));
        }
        let name = HeaderName::from_bytes(k.trim().as_bytes())
            .map_err(|_| format!("Invalid request header name '{k}'"))?;
        let value = HeaderValue::from_str(&v)
            .map_err(|_| format!("Invalid request header value for '{k}'"))?;
        out.push((name, value));
    }
    Ok(out)
}

fn is_text_like_content_type(content_type: Option<&str>) -> bool {
    let Some(ct) = content_type else {
        return false;
    };
    let mime = ct
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    mime.starts_with("text/")
        || mime == "application/json"
        || mime == "application/javascript"
        || mime == "application/xml"
        || mime == "application/x-www-form-urlencoded"
        || mime.ends_with("+json")
        || mime.ends_with("+xml")
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotionApiRequest {
    pub url: String,
    pub method: String,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    #[serde(default)]
    pub body_base64: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElnApiRequest {
    pub provider: ElnProvider,
    pub url: String,
    pub method: String,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    #[serde(default)]
    pub body_base64: Option<String>,
    #[serde(default)]
    pub approved_base_url: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotionApiResponse {
    pub status: u16,
    pub ok: bool,
    pub text: String,
    pub headers: HashMap<String, String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes_base64: Option<String>,
}

pub type ElnApiResponse = NotionApiResponse;

pub fn decode_request_body(
    body: Option<&str>,
    body_base64: Option<&str>,
) -> Result<Option<Vec<u8>>, String> {
    if body.is_some() && body_base64.is_some() {
        return Err("Proxy request cannot specify both 'body' and 'bodyBase64'".to_string());
    }
    if let Some(b64) = body_base64 {
        let trimmed = b64.trim();
        let max_encoded_len = MAX_PROXY_REQUEST_BYTES.div_ceil(3) * 4;
        if trimmed.len() > max_encoded_len {
            return Err(format!(
                "Base64 request body exceeds {MAX_PROXY_REQUEST_BYTES} byte decoded cap"
            ));
        }
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(trimmed)
            .map_err(|e| format!("Invalid bodyBase64 payload: {e}"))?;
        if decoded.len() > MAX_PROXY_REQUEST_BYTES {
            return Err(format!(
                "Decoded request body ({} bytes) exceeds {MAX_PROXY_REQUEST_BYTES} byte cap",
                decoded.len()
            ));
        }
        return Ok(Some(decoded));
    }
    if let Some(text) = body {
        if text.len() > MAX_PROXY_REQUEST_BYTES {
            return Err(format!(
                "Text request body ({} bytes) exceeds {MAX_PROXY_REQUEST_BYTES} byte cap",
                text.len()
            ));
        }
        return Ok(Some(text.as_bytes().to_vec()));
    }
    Ok(None)
}

fn resolve_approved_elabftw_base(
    state: &IntegrationState,
    req_base: Option<&str>,
) -> Result<url::Url, String> {
    let pinned = state.approved_elabftw_base_url();
    match (pinned, req_base) {
        (Some(pinned_url), Some(raw_req)) if !raw_req.trim().is_empty() => {
            let parsed_req = validate_elabftw_base_url(raw_req)?;
            if !is_same_https_origin(&pinned_url, &parsed_req) {
                return Err(format!(
                    "Requested eLabFTW base '{}' does not match user-approved pinned origin '{}'",
                    parsed_req.origin().ascii_serialization(),
                    pinned_url.origin().ascii_serialization()
                ));
            }
            Ok(pinned_url)
        }
        (Some(pinned_url), _) => Ok(pinned_url),
        (None, Some(raw_req)) if !raw_req.trim().is_empty() => validate_elabftw_base_url(raw_req),
        (None, _) => Err(
            "eLabFTW proxy requires an explicit user-approved HTTPS base URL".to_string(),
        ),
    }
}

pub async fn execute_eln_request(
    state: &IntegrationState,
    req: ElnApiRequest,
) -> Result<ElnApiResponse, String> {
    if state.is_strict_offline() {
        return Err(match req.provider {
            ElnProvider::Notion => {
                "Strict Offline Mode is active: outbound requests to api.notion.com are blocked. Disable Strict Offline Mode to publish to Notion.".to_string()
            }
            provider => format!(
                "Strict Offline Mode is active: outbound {} ELN requests are blocked. Disable Strict Offline Mode in Settings to publish.",
                provider.display_name()
            ),
        });
    }

    let approved_base = match req.provider {
        ElnProvider::ElabFtw => {
            Some(resolve_approved_elabftw_base(state, req.approved_base_url.as_deref())?)
        }
        ElnProvider::Notion | ElnProvider::Benchling => None,
    };

    let mut current_url = validate_eln_url(req.provider, &req.url, approved_base.as_ref())?;
    let mut current_method = validate_http_method(&req.method)?;
    let mut current_headers = validate_and_collect_headers(req.headers)?;
    let mut current_body = decode_request_body(req.body.as_deref(), req.body_base64.as_deref())?;

    let client = state.client();
    let mut resp = None;

    for hop in 0..=MAX_PROXY_REDIRECTS {
        if state.is_strict_offline() {
            return Err(format!(
                "Strict Offline Mode was enabled: aborting outbound {} request.",
                req.provider.display_name()
            ));
        }

        let host = current_url
            .host_str()
            .ok_or_else(|| "ELN proxy URL is missing a host".to_string())?;
        verify_dns_not_private(host, 443).await?;

        let mut header_map = HeaderMap::new();
        for (name, val) in &current_headers {
            header_map.insert(name.clone(), val.clone());
        }

        let mut builder = client.request(current_method.clone(), current_url.as_str());
        builder = builder.headers(header_map);
        if let Some(ref raw_bytes) = current_body {
            builder = builder.body(raw_bytes.clone());
        }

        let candidate = builder.send().await.map_err(|e| {
            format!(
                "{} API request failed: {}",
                req.provider.display_name(),
                redact_secrets(&e.to_string())
            )
        })?;

        let status = candidate.status();
        if status.is_redirection() {
            if hop >= MAX_PROXY_REDIRECTS {
                return Err(format!(
                    "Too many redirects (maximum {MAX_PROXY_REDIRECTS} allowed)"
                ));
            }
            let Some(loc_header) = candidate.headers().get(reqwest::header::LOCATION) else {
                resp = Some(candidate);
                break;
            };
            let loc_str = loc_header
                .to_str()
                .map_err(|_| "Redirect Location header is not valid ASCII".to_string())?;
            let next_url = current_url.join(loc_str).map_err(|e| {
                format!(
                    "Invalid redirect Location '{}': {}",
                    redact_secrets(loc_str),
                    redact_secrets(&e.to_string())
                )
            })?;

            validate_eln_redirect(req.provider, &current_url, &next_url, approved_base.as_ref())?;
            strip_sensitive_headers_for_redirect(&current_url, &next_url, &mut current_headers);

            if matches!(status.as_u16(), 301 | 302 | 303)
                && current_method != reqwest::Method::GET
                && current_method != reqwest::Method::HEAD
            {
                current_method = reqwest::Method::GET;
                current_body = None;
                current_headers.retain(|(name, _)| name.as_str() != "content-type");
            }

            current_url = next_url;
            continue;
        }

        resp = Some(candidate);
        break;
    }

    let mut resp = resp.ok_or_else(|| {
        format!("{} API request produced no response", req.provider.display_name())
    })?;
    let status = resp.status().as_u16();
    let ok = resp.status().is_success();

    if let Some(cl) = resp.content_length() {
        if cl > MAX_PROXY_RESPONSE_BYTES as u64 {
            return Err(format!(
                "Response size ({cl} bytes) exceeds {MAX_PROXY_RESPONSE_BYTES} byte proxy cap"
            ));
        }
    }

    let mut resp_headers = HashMap::new();
    for (k, v) in resp.headers() {
        if let Ok(val_str) = v.to_str() {
            resp_headers.insert(k.as_str().to_ascii_lowercase(), val_str.to_string());
        }
    }

    let mut bytes = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Failed reading {} response body: {e}", req.provider.display_name()))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_PROXY_RESPONSE_BYTES {
            return Err(format!(
                "Response stream exceeded {MAX_PROXY_RESPONSE_BYTES} byte proxy cap"
            ));
        }
        bytes.extend_from_slice(&chunk);
    }

    let content_type = resp_headers.get("content-type").map(|s| s.as_str());
    let text_like = is_text_like_content_type(content_type);
    let utf8_res = std::str::from_utf8(&bytes);
    let bytes_base64 = if !text_like || utf8_res.is_err() {
        Some(base64::engine::general_purpose::STANDARD.encode(&bytes))
    } else {
        None
    };
    let text = match utf8_res {
        Ok(s) => s.to_string(),
        Err(_) => String::from_utf8_lossy(&bytes).into_owned(),
    };

    Ok(NotionApiResponse {
        status,
        ok,
        text,
        headers: resp_headers,
        bytes_base64,
    })
}

pub async fn execute_notion_request(
    state: &IntegrationState,
    req: NotionApiRequest,
) -> Result<NotionApiResponse, String> {
    execute_eln_request(
        state,
        ElnApiRequest {
            provider: ElnProvider::Notion,
            url: req.url,
            method: req.method,
            headers: req.headers,
            body: req.body,
            body_base64: req.body_base64,
            approved_base_url: None,
        },
    )
    .await
}

fn default_llm_method() -> String {
    "POST".to_string()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmApiRequest {
    #[serde(default)]
    pub provider: Option<LlmProvider>,
    pub url: String,
    #[serde(default = "default_llm_method")]
    pub method: String,
    pub headers: Option<HashMap<String, String>>,
    pub body: Option<String>,
    #[serde(default)]
    pub body_base64: Option<String>,
}

pub type LlmApiResponse = NotionApiResponse;

fn extract_raw_http_authority_host(trimmed_url: &str) -> Option<&str> {
    if !trimmed_url
        .get(..7)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("http://"))
    {
        return None;
    }
    let rest = trimmed_url.get(7..)?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') || authority.starts_with('[') {
        return None;
    }
    let (host, port_str) = authority.split_once(':')?;
    if host.is_empty() || port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(host)
}

pub fn validate_ollama_url(raw_url: &str) -> Result<url::Url, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty()
        || trimmed
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace() || b == b'\\')
    {
        return Err(
            "Ollama URL must be non-empty and contain no whitespace, backslashes, or control characters"
                .to_string(),
        );
    }
    if raw_path_has_encoded_traversal(trimmed) {
        return Err("Blocked encoded path traversal sequence in Ollama URL".to_string());
    }
    let raw_host = extract_raw_http_authority_host(trimmed).ok_or_else(|| {
        format!(
            "Ollama URL must use http://127.0.0.1:{ALLOWED_OLLAMA_PORT}/api/* or http://localhost:{ALLOWED_OLLAMA_PORT}/api/*"
        )
    })?;
    let raw_host_lower = raw_host.to_ascii_lowercase();
    if raw_host_lower != "127.0.0.1" && raw_host_lower != "localhost" {
        return Err(format!(
            "Host '{raw_host}' is not allowed for local Ollama: strictly requires 127.0.0.1 or localhost on port {ALLOWED_OLLAMA_PORT}"
        ));
    }
    let mut parsed =
        url::Url::parse(trimmed).map_err(|e| format!("Invalid Ollama URL '{trimmed}': {e}"))?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Ollama URL must not contain embedded credentials".to_string());
    }
    if parsed.scheme() != "http" || parsed.port() != Some(ALLOWED_OLLAMA_PORT) {
        return Err(format!(
            "Local Ollama proxy strictly requires http:// on loopback port {ALLOWED_OLLAMA_PORT}"
        ));
    }
    let path = parsed.path();
    if !path.starts_with("/api/") || path.len() <= "/api/".len() {
        return Err(format!("Blocked Ollama path '{path}': only /api/* endpoints are permitted"));
    }
    parsed
        .set_host(Some(ALLOWED_OLLAMA_HOST))
        .map_err(|_| "Failed to pin Ollama host to 127.0.0.1".to_string())?;
    Ok(parsed)
}

pub fn validate_cloud_llm_url(provider: LlmProvider, raw_url: &str) -> Result<url::Url, String> {
    let Some(expected_host) = provider.allowed_cloud_host() else {
        return Err("validate_cloud_llm_url called for non-cloud provider".to_string());
    };
    if raw_path_has_encoded_traversal(raw_url) {
        return Err(format!(
            "Blocked encoded path traversal sequence in {} proxy URL",
            provider.display_name()
        ));
    }
    let parsed = parse_strict_https_443_url(raw_url, &format!("{} LLM proxy", provider.display_name()))?;
    let host = match parsed.host() {
        Some(url::Host::Domain(d)) => d.to_ascii_lowercase(),
        Some(url::Host::Ipv4(ip)) => {
            return Err(format!(
                "Blocked raw IPv4 host '{ip}': {} proxy strictly requires https://{expected_host}",
                provider.display_name()
            ));
        }
        Some(url::Host::Ipv6(ip)) => {
            return Err(format!(
                "Blocked raw IPv6 host '{ip}': {} proxy strictly requires https://{expected_host}",
                provider.display_name()
            ));
        }
        None => return Err(format!("{} LLM proxy URL is missing a host", provider.display_name())),
    };
    if host != expected_host {
        return Err(format!(
            "Host '{host}' is not allowed: {} proxy is strictly allowlisted only to '{expected_host}'",
            provider.display_name()
        ));
    }
    Ok(parsed)
}

pub fn validate_llm_url(
    provider: Option<LlmProvider>,
    raw_url: &str,
) -> Result<(LlmProvider, url::Url), String> {
    if let Some(p) = provider {
        let url = match p {
            LlmProvider::Ollama => validate_ollama_url(raw_url)?,
            LlmProvider::Anthropic | LlmProvider::OpenAi | LlmProvider::Gemini => {
                validate_cloud_llm_url(p, raw_url)?
            }
        };
        return Ok((p, url));
    }

    let trimmed = raw_url.trim();
    if trimmed
        .get(..7)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("http://"))
    {
        let url = validate_ollama_url(trimmed)?;
        return Ok((LlmProvider::Ollama, url));
    }

    let parsed = parse_strict_https_443_url(trimmed, "LLM proxy")?;
    let host = parsed
        .host_str()
        .ok_or_else(|| "LLM proxy URL is missing a host".to_string())?
        .to_ascii_lowercase();
    let inferred = match host.as_str() {
        ALLOWED_ANTHROPIC_HOST => LlmProvider::Anthropic,
        ALLOWED_OPENAI_HOST => LlmProvider::OpenAi,
        ALLOWED_GEMINI_HOST => LlmProvider::Gemini,
        _ => {
            return Err(format!(
                "Host '{host}' is not allowed: LLM proxy permits only local Ollama or HTTPS BYOK hosts ({ALLOWED_ANTHROPIC_HOST}, {ALLOWED_OPENAI_HOST}, {ALLOWED_GEMINI_HOST})"
            ));
        }
    };
    let validated = validate_cloud_llm_url(inferred, trimmed)?;
    Ok((inferred, validated))
}

fn is_same_ollama_origin(a: &url::Url, b: &url::Url) -> bool {
    a.scheme() == "http"
        && b.scheme() == "http"
        && a.port() == Some(ALLOWED_OLLAMA_PORT)
        && b.port() == Some(ALLOWED_OLLAMA_PORT)
        && a.host_str() == Some(ALLOWED_OLLAMA_HOST)
        && b.host_str() == Some(ALLOWED_OLLAMA_HOST)
}

pub const ALLOWED_OFFLINE_OLLAMA_PATHS: &[&str] = &[
    "/api/tags",
    "/api/generate",
    "/api/chat",
    "/api/embed",
    "/api/embeddings",
    "/api/show",
    "/api/version",
];

pub fn validate_offline_ollama_policy(
    method: &reqwest::Method,
    url: &url::Url,
) -> Result<(), String> {
    if method != reqwest::Method::GET && method != reqwest::Method::POST {
        return Err(format!(
            "Strict Offline Mode restricts local Ollama proxy to GET/POST (blocked method '{}')",
            method.as_str()
        ));
    }
    if !ALLOWED_OFFLINE_OLLAMA_PATHS.contains(&url.path()) {
        return Err(format!(
            "Strict Offline Mode restricts local Ollama to local inference/metadata endpoints (blocked '{}')",
            url.path()
        ));
    }
    Ok(())
}

pub fn validate_llm_redirect_for_state(
    state: &IntegrationState,
    provider: LlmProvider,
    method: &reqwest::Method,
    current: &url::Url,
    next: &url::Url,
) -> Result<url::Url, String> {
    if provider == LlmProvider::Ollama {
        let validated_next = validate_ollama_url(next.as_str())?;
        if !is_same_ollama_origin(current, &validated_next) {
            return Err("Blocked cross-origin local Ollama redirect".to_string());
        }
        if state.is_strict_offline() {
            validate_offline_ollama_policy(method, &validated_next)?;
        }
        return Ok(validated_next);
    }

    if state.is_strict_offline() {
        return Err(format!(
            "Strict Offline Mode is active: aborting outbound {} BYOK redirect.",
            provider.display_name()
        ));
    }
    if current.scheme() == "https" && next.scheme() != "https" {
        return Err(format!(
            "Blocked insecure HTTPS-to-{} redirect downgrade to '{next}'",
            next.scheme()
        ));
    }
    if !is_same_https_origin(current, next) {
        return Err(format!(
            "Blocked cross-origin {} redirect from '{}' to '{}'",
            provider.display_name(),
            current.origin().ascii_serialization(),
            next.origin().ascii_serialization()
        ));
    }
    validate_cloud_llm_url(provider, next.as_str())
}

pub fn prepare_llm_request(
    state: &IntegrationState,
    req: &LlmApiRequest,
) -> Result<
    (
        LlmProvider,
        url::Url,
        reqwest::Method,
        Vec<(HeaderName, HeaderValue)>,
        Option<Vec<u8>>,
    ),
    String,
> {
    if state.is_strict_offline() {
        if let Some(p) = req.provider {
            if !p.is_local_only() {
                return Err(format!(
                    "Strict Offline Mode is active: outbound {} BYOK requests are blocked.",
                    p.display_name()
                ));
            }
        }
    }

    let (provider, validated_url) = validate_llm_url(req.provider, &req.url)?;

    if !provider.is_local_only() && state.is_strict_offline() {
        return Err(format!(
            "Strict Offline Mode is active: outbound {} BYOK requests are blocked.",
            provider.display_name()
        ));
    }

    let method = validate_http_method(&req.method)?;
    if provider.is_local_only() && state.is_strict_offline() {
        validate_offline_ollama_policy(&method, &validated_url)?;
    }
    let headers = validate_and_collect_headers(req.headers.clone())?;
    let body = decode_request_body(req.body.as_deref(), req.body_base64.as_deref())?;

    Ok((provider, validated_url, method, headers, body))
}

pub async fn execute_llm_request(
    state: &IntegrationState,
    req: LlmApiRequest,
) -> Result<LlmApiResponse, String> {
    let (provider, mut current_url, mut current_method, mut current_headers, mut current_body) =
        prepare_llm_request(state, &req)?;

    let client = if provider.is_local_only() {
        state.ollama_client()
    } else {
        state.client()
    };
    let mut resp = None;

    for hop in 0..=MAX_PROXY_REDIRECTS {
        if !provider.is_local_only() {
            if state.is_strict_offline() {
                return Err(format!(
                    "Strict Offline Mode was enabled: aborting outbound {} BYOK request.",
                    provider.display_name()
                ));
            }
            let host = current_url
                .host_str()
                .ok_or_else(|| "LLM proxy URL is missing a host".to_string())?;
            verify_dns_not_private(host, 443).await?;
        } else {
            if current_url.scheme() != "http"
                || current_url.host_str() != Some(ALLOWED_OLLAMA_HOST)
                || current_url.port() != Some(ALLOWED_OLLAMA_PORT)
                || !current_url.path().starts_with("/api/")
            {
                return Err(
                    "Refusing local Ollama request that escaped loopback 127.0.0.1:11434/api/*"
                        .to_string(),
                );
            }
            if state.is_strict_offline() {
                validate_offline_ollama_policy(&current_method, &current_url)?;
            }
        }

        let mut header_map = HeaderMap::new();
        for (name, val) in &current_headers {
            header_map.insert(name.clone(), val.clone());
        }

        let mut builder = client.request(current_method.clone(), current_url.as_str());
        builder = builder.headers(header_map);
        if let Some(ref raw_bytes) = current_body {
            builder = builder.body(raw_bytes.clone());
        }

        let candidate = builder.send().await.map_err(|e| {
            format!(
                "{} API request failed: {}",
                provider.display_name(),
                redact_secrets(&e.to_string())
            )
        })?;

        let status = candidate.status();
        if status.is_redirection() {
            if hop >= MAX_PROXY_REDIRECTS {
                return Err(format!(
                    "Too many redirects (maximum {MAX_PROXY_REDIRECTS} allowed)"
                ));
            }
            let Some(loc_header) = candidate.headers().get(reqwest::header::LOCATION) else {
                resp = Some(candidate);
                break;
            };
            let loc_str = loc_header
                .to_str()
                .map_err(|_| "Redirect Location header is not valid ASCII".to_string())?;
            let next_url = current_url.join(loc_str).map_err(|e| {
                format!(
                    "Invalid redirect Location '{}': {}",
                    redact_secrets(loc_str),
                    redact_secrets(&e.to_string())
                )
            })?;

            let mut next_method = current_method.clone();
            let mut next_body = current_body.clone();
            let mut next_headers = current_headers.clone();

            if matches!(status.as_u16(), 301 | 302 | 303)
                && next_method != reqwest::Method::GET
                && next_method != reqwest::Method::HEAD
            {
                next_method = reqwest::Method::GET;
                next_body = None;
                next_headers.retain(|(name, _)| name.as_str() != "content-type");
            }

            let validated_next = validate_llm_redirect_for_state(
                state,
                provider,
                &next_method,
                &current_url,
                &next_url,
            )?;
            strip_sensitive_headers_for_redirect(&current_url, &validated_next, &mut next_headers);

            current_method = next_method;
            current_body = next_body;
            current_headers = next_headers;
            current_url = validated_next;
            continue;
        }

        resp = Some(candidate);
        break;
    }

    let mut resp = resp.ok_or_else(|| {
        format!("{} API request produced no response", provider.display_name())
    })?;
    let status = resp.status().as_u16();
    let ok = resp.status().is_success();

    if let Some(cl) = resp.content_length() {
        if cl > MAX_PROXY_RESPONSE_BYTES as u64 {
            return Err(format!(
                "Response size ({cl} bytes) exceeds {MAX_PROXY_RESPONSE_BYTES} byte proxy cap"
            ));
        }
    }

    let mut resp_headers = HashMap::new();
    for (k, v) in resp.headers() {
        if let Ok(val_str) = v.to_str() {
            resp_headers.insert(k.as_str().to_ascii_lowercase(), val_str.to_string());
        }
    }

    let mut bytes = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Failed reading {} response body: {e}", provider.display_name()))?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_PROXY_RESPONSE_BYTES {
            return Err(format!(
                "Response stream exceeded {MAX_PROXY_RESPONSE_BYTES} byte proxy cap"
            ));
        }
        bytes.extend_from_slice(&chunk);
    }

    let content_type = resp_headers.get("content-type").map(|s| s.as_str());
    let text_like = is_text_like_content_type(content_type);
    let utf8_res = std::str::from_utf8(&bytes);
    let bytes_base64 = if !text_like || utf8_res.is_err() {
        Some(base64::engine::general_purpose::STANDARD.encode(&bytes))
    } else {
        None
    };
    let text = match utf8_res {
        Ok(s) => s.to_string(),
        Err(_) => String::from_utf8_lossy(&bytes).into_owned(),
    };

    Ok(NotionApiResponse {
        status,
        ok,
        text,
        headers: resp_headers,
        bytes_base64,
    })
}
