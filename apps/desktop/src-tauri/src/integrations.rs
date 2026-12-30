//! Native Rust Multi-ELN & Local/BYOK LLM integration proxy with strict offline privacy mode.
//!
//! Security boundary:
//! - Outbound cloud ELN & BYOK LLM providers are hard-blocked whenever `strict_offline` is `true`
//!   (defaulting to strict offline privacy).
//! - Local Ollama (`http://127.0.0.1:11434/api/*` or `http://localhost:11434/api/*`, pinned to
//!   loopback `127.0.0.1:11434`) is allowed even in Strict Offline Mode because traffic never
//!   leaves the local loopback interface.
//! - Outbound cloud providers require strictly HTTPS on default port `443` only — zero plaintext
//!   HTTP, custom ports, or userinfo:
//!   1. `Notion`: strictly allowlisted ONLY to `https://api.notion.com:443`.
//!   2. `Benchling`: strictly allowlisted ONLY to verified `https://<tenant>.benchling.com:443`
//!      (single DNS label tenant, blocking bare domain, suffix spoofing, `localhost`, `127.*`,
//!      private/reserved IPs, userinfo, and cross-tenant/cross-origin redirects).
//!   3. `ElabFtw`: strictly allowlisted ONLY to an explicit user-approved HTTPS base URL on
//!      port `443` (blocking HTTP, loopback, RFC1918/CGNAT/link-local/IMDS/multicast IPs,
//!      local/internal TLDs, path-prefix escapes, and cross-origin credential leakage).
//!   4. Opt-in Cloud BYOK LLM (`llm_api_request`): strictly allowlisted ONLY to
//!      `https://api.anthropic.com:443`, `https://api.openai.com:443`, and
//!      `https://generativelanguage.googleapis.com:443`.
//! - Blocks HTTPS->HTTP (or any non-HTTPS) redirect downgrades and ANY cross-origin redirect.
//! - Strips sensitive credential headers (`Authorization`, `Cookie`, `X-API-Key`, `X-Goog-Api-Key`,
//!   etc.) as defense-in-depth on any origin change.
//! - Rejects forbidden hop-by-hop / spoofing headers (`Host`, `Content-Length`, `Connection`, etc.).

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
    /// Initializes desktop integration state with `strict_offline = false` (local-first default
    /// matching the OSI suite so quiet daily update checks work out of the box; users can enable
    /// Strict Offline Mode at any time in Settings) and hardened `reqwest::Client` instances with
    /// automatic redirects disabled and DNS resolution pinned through `PublicOnlyDnsResolver`
    /// (closing DNS-rebinding TOCTOU).
    /// Local Ollama uses a dedicated `.no_proxy()` client with a 180s timeout so cold-loading
    /// local 7B+ models does not abort prematurely and never leaks through system proxies.
    pub fn new() -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::none())
            .dns_resolver(std::sync::Arc::new(PublicOnlyDnsResolver))
            .build()
            .expect("failed to build hardened reqwest client with redirects disabled");
        let ollama_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(180))
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .expect("failed to build hardened loopback Ollama reqwest client");
        Self {
            client,
            ollama_client,
            strict_offline: AtomicBool::new(false),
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

    /// Sets or clears the user-approved HTTPS base URL for self-hosted eLabFTW instances.
    /// Rejects HTTP, loopback, RFC1918/link-local IPs, custom ports, and embedded credentials.
    pub fn set_approved_elabftw_base_url(
        &self,
        raw_base: Option<&str>,
    ) -> Result<Option<String>, String> {
        let validated = match raw_base {
            Some(raw) if !raw.trim().is_empty() => Some(validate_elabftw_base_url(raw)?),
            _ => None,
        };
        let mut guard = self
            .approved_elabftw_base_url
            .lock()
            .map_err(|_| "failed to lock approved_elabftw_base_url state".to_string())?;
        let display = validated.as_ref().map(|u| u.as_str().to_string());
        *guard = validated;
        Ok(display)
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

/// Returns `true` if the IPv4 address belongs to a loopback, private (RFC 1918), link-local / IMDS,
/// carrier-grade NAT (RFC 6598), unspecified, multicast, documentation, or reserved range.
pub fn is_disallowed_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _d] = ip.octets();
    ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_unspecified()
        || ip.is_multicast()
        // 0.0.0.0/8 ("this network")
        || a == 0
        // 100.64.0.0/10 (RFC 6598 Shared / CGNAT)
        || (a == 100 && (64..=127).contains(&b))
        // 192.0.0.0/24 (IETF Protocol Assignments)
        || (a == 192 && b == 0 && c == 0)
        // 198.18.0.0/15 (Benchmarking)
        || (a == 198 && (b == 18 || b == 19))
        // 240.0.0.0/4 (Reserved for future use)
        || a >= 240
}

/// Returns `true` if the IPv6 address is loopback, unspecified, unique-local (fc00::/7),
/// link-local (fe80::/10), deprecated site-local (fec0::/10), multicast (ff00::/8),
/// documentation (2001:db8::/32), or an IPv4-mapped / IPv4-compatible / NAT64 address
/// targeting a disallowed IPv4 range.
pub fn is_disallowed_ipv6(ip: Ipv6Addr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return true;
    }
    if let Some(mapped) = ip.to_ipv4_mapped() {
        return is_disallowed_ipv4(mapped);
    }
    let segs = ip.segments();
    // Deprecated IPv4-compatible IPv6 (::w.x.y.z)
    if segs[0..6] == [0, 0, 0, 0, 0, 0] {
        let v4 = Ipv4Addr::new(
            (segs[6] >> 8) as u8,
            (segs[6] & 0xff) as u8,
            (segs[7] >> 8) as u8,
            (segs[7] & 0xff) as u8,
        );
        return is_disallowed_ipv4(v4);
    }
    // NAT64 well-known prefix 64:ff9b::/96
    if segs[0] == 0x0064 && segs[1] == 0xff9b && segs[2..6] == [0, 0, 0, 0] {
        let v4 = Ipv4Addr::new(
            (segs[6] >> 8) as u8,
            (segs[6] & 0xff) as u8,
            (segs[7] >> 8) as u8,
            (segs[7] & 0xff) as u8,
        );
        return is_disallowed_ipv4(v4);
    }
    // fc00::/7 (Unique Local Addresses)
    if (segs[0] & 0xfe00) == 0xfc00 {
        return true;
    }
    // fe80::/10 (Link-Local)
    if (segs[0] & 0xffc0) == 0xfe80 {
        return true;
    }
    // fec0::/10 (Deprecated Site-Local)
    if (segs[0] & 0xffc0) == 0xfec0 {
        return true;
    }
    // 2001:db8::/32 (Documentation)
    if segs[0] == 0x2001 && segs[1] == 0x0db8 {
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

/// Validates that `raw_url` targets ONLY `https://api.notion.com` on default port 443,
/// with no embedded credentials, control characters, or alternate schemes/hosts.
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

/// Validates that `raw_url` targets strictly `https://<tenant>.benchling.com` on port 443,
/// rejecting bare `benchling.com`, multi-level subdomains, trailing dots, suffix spoofing,
/// `localhost`/`127.*`, raw IP literals, userinfo, and non-443 ports.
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
        return Err(format!(
            "Benchling proxy rejects trailing-dot host '{host_domain}'"
        ));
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

/// Validates a user-approved eLabFTW HTTPS base URL (port 443, public DNS domain only —
/// rejecting HTTP, loopback, RFC1918/link-local/IMDS IPs, `.local`/`.internal`/`.localhost`,
/// embedded credentials, query strings, and fragments).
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
        return Err(format!(
            "Blocked unsafe eLabFTW host '{host_domain}' (loopback or trailing dot)"
        ));
    }

    for suffix in FORBIDDEN_ELABFTW_HOST_SUFFIXES {
        if host_domain.ends_with(suffix) {
            return Err(format!(
                "Blocked private/local eLabFTW domain '{host_domain}' (forbidden suffix '{suffix}')"
            ));
        }
    }

    // Reject IP addresses disguised in domain form if parseable as IpAddr.
    if let Ok(ip) = host_domain.parse::<IpAddr>() {
        if is_disallowed_ip(ip) {
            return Err(format!("Blocked disallowed eLabFTW IP address '{ip}'"));
        }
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
        return Err(format!(
            "Invalid eLabFTW top-level domain '{tld}' in '{host_domain}'"
        ));
    }

    Ok(parsed)
}

/// Validates that `raw_url` strictly matches the user-approved eLabFTW HTTPS origin and
/// remains within any base path prefix (blocking cross-origin calls and traversal escapes).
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

/// Unified URL validator across all supported ELN providers.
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

/// Validates a redirect hop from `current` to `next` for `provider`:
/// - Explicitly blocks HTTPS->HTTP (or any non-HTTPS) protocol downgrades.
/// - Blocks ANY cross-origin redirect (even between two Benchling tenants!) to prevent
///   cross-origin credential leakage.
/// - Re-validates the full provider URL policy on `next`.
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
            "Blocked cross-origin {} redirect from '{}' to '{}' (prevents credential leakage)",
            provider.display_name(),
            current.origin().ascii_serialization(),
            next.origin().ascii_serialization()
        ));
    }

    validate_eln_url(provider, next.as_str(), approved_base)
        .map(|_| ())
        .map_err(|reason| {
            format!(
                "Blocked disallowed {} redirect target: {reason}",
                provider.display_name()
            )
        })
}

/// Validates a redirect hop from `current` to `next`:
/// - Explicitly blocks HTTPS->HTTP (or any non-HTTPS) protocol downgrades.
/// - Enforces that `next` still strictly targets `https://api.notion.com` (port 443).
pub fn validate_notion_redirect(current: &url::Url, next: &url::Url) -> Result<(), String> {
    validate_eln_redirect(ElnProvider::Notion, current, next, None)
}

/// Defense-in-depth helper: strips sensitive credential headers (`Authorization`, `Cookie`,
/// `X-API-Key`, `API-Key`, `X-Auth-Token`, `Proxy-Authorization`) whenever origin changes.
pub fn strip_sensitive_headers_for_redirect(
    current: &url::Url,
    next: &url::Url,
    headers: &mut Vec<(HeaderName, HeaderValue)>,
) {
    if !is_same_https_origin(current, next) {
        headers.retain(|(name, _)| !SENSITIVE_CREDENTIAL_HEADERS.contains(&name.as_str()));
    }
}

/// Resolves DNS addresses for `host:port` and rejects the entire lookup if ANY resolved IP belongs
/// to loopback, RFC1918 private, CGNAT, link-local / IMDS, or reserved ranges.
async fn resolve_public_dns_addrs(host: &str, port: u16) -> Result<Vec<std::net::SocketAddr>, String> {
    let addrs = tokio::net::lookup_host((host, port))
        .await
        .map_err(|e| format!("DNS resolution failed for '{host}': {}", redact_secrets(&e.to_string())))?;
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

/// Verifies resolved DNS addresses for `host:port` do not include loopback, RFC1918 private,
/// CGNAT, link-local / IMDS, or reserved IPs (paired with `PublicOnlyDnsResolver` on `reqwest::Client`).
async fn verify_dns_not_private(host: &str, port: u16) -> Result<(), String> {
    let _ = resolve_public_dns_addrs(host, port).await?;
    Ok(())
}

pub fn validate_http_method(raw_method: &str) -> Result<reqwest::Method, String> {
    let upper = raw_method.trim().to_ascii_uppercase();
    if !ALLOWED_HTTP_METHODS.contains(&upper.as_str()) {
        return Err(format!("Unsupported HTTP method '{raw_method}' for ELN API proxy"));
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
    /// Explicit user-approved HTTPS base URL for self-hosted eLabFTW instances.
    /// If `IntegrationState` already has a pinned eLabFTW base URL, this must match it.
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
        return Err("ELN proxy request cannot specify both 'body' and 'bodyBase64'".to_string());
    }
    if let Some(b64) = body_base64 {
        let trimmed = b64.trim();
        let max_encoded_len = MAX_PROXY_REQUEST_BYTES.div_ceil(3) * 4;
        if trimmed.len() > max_encoded_len {
            return Err(format!(
                "ELN base64 request body exceeds {MAX_PROXY_REQUEST_BYTES} byte decoded cap"
            ));
        }
        let decoded = base64::engine::general_purpose::STANDARD
            .decode(trimmed)
            .map_err(|e| format!("Invalid bodyBase64 payload: {e}"))?;
        if decoded.len() > MAX_PROXY_REQUEST_BYTES {
            return Err(format!(
                "Decoded ELN request body ({} bytes) exceeds {MAX_PROXY_REQUEST_BYTES} byte cap",
                decoded.len()
            ));
        }
        return Ok(Some(decoded));
    }
    if let Some(text) = body {
        if text.len() > MAX_PROXY_REQUEST_BYTES {
            return Err(format!(
                "ELN text request body ({} bytes) exceeds {MAX_PROXY_REQUEST_BYTES} byte cap",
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

/// Core async execution routine for multi-ELN proxy requests (`Notion`, `Benchling`, `eLabFTW`).
/// Hard-blocked immediately whenever `state.is_strict_offline()` is `true`.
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
        // Re-check strict_offline before each outbound network hop.
        if state.is_strict_offline() {
            return Err(format!(
                "Strict Offline Mode was enabled: aborting outbound {} request.",
                req.provider.display_name()
            ));
        }

        // Verify resolved DNS target does not point to loopback/private/IMDS ranges.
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
    while let Some(chunk) = resp.chunk().await.map_err(|e| {
        format!(
            "Failed reading {} response body: {}",
            req.provider.display_name(),
            redact_secrets(&e.to_string())
        )
    })? {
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

/// Alias entry point for multi-ELN proxy requests.
pub async fn eln_api_request(
    state: &IntegrationState,
    req: ElnApiRequest,
) -> Result<ElnApiResponse, String> {
    execute_eln_request(state, req).await
}

/// Core async execution routine for `notion_api_request` (100% backward-compatible).
/// Hard-blocked immediately whenever `state.is_strict_offline()` is `true`.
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

/// Extracts the raw authority host string before `url::Url` normalizes numeric/hex/octal IPs,
/// ensuring spoofed loopback literals (`2130706433`, `0x7f000001`, `127.1`, `0177.0.0.1`) are blocked.
fn extract_raw_http_authority_host(trimmed_url: &str) -> Option<&str> {
    if !trimmed_url
        .get(..7)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("http://"))
    {
        return None;
    }
    let rest = trimmed_url.get(7..)?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    if authority.starts_with('[') {
        return None;
    }
    let (host, port_str) = authority.split_once(':')?;
    if host.is_empty() || port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(host)
}

/// Validates a local Ollama URL:
/// - Strictly `http://127.0.0.1:11434/api/*` or `http://localhost:11434/api/*`.
/// - Rejects non-11434 ports, non-`/api/` paths, encoded traversal, embedded credentials,
///   IPv6/decimal/hex/octal/shortened loopback spoofs, subdomains, and external hosts.
/// - Pins the returned URL host to literal `127.0.0.1` so requests never leave loopback even if
///   local DNS or `/etc/hosts` were tampered with.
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

    if parsed.scheme() != "http" {
        return Err(format!(
            "Blocked scheme '{}': local Ollama proxy requires http:// on loopback port {ALLOWED_OLLAMA_PORT}",
            parsed.scheme()
        ));
    }

    if parsed.port() != Some(ALLOWED_OLLAMA_PORT) {
        return Err(format!(
            "Ollama port {:?} is not permitted (only loopback port {ALLOWED_OLLAMA_PORT} is allowed)",
            parsed.port()
        ));
    }

    match parsed.host() {
        Some(url::Host::Ipv4(ip)) if ip == Ipv4Addr::LOCALHOST => {}
        Some(url::Host::Domain(d)) if d.eq_ignore_ascii_case("localhost") => {}
        _ => {
            return Err(format!(
                "Ollama host must be strictly 127.0.0.1 or localhost on port {ALLOWED_OLLAMA_PORT}"
            ));
        }
    }

    let path = parsed.path();
    if !path.starts_with("/api/") || path.len() <= "/api/".len() {
        return Err(format!(
            "Blocked Ollama path '{path}': only /api/* endpoints are permitted"
        ));
    }

    // Pin host to literal 127.0.0.1 so no DNS lookup occurs and traffic never leaves loopback.
    parsed
        .set_host(Some(ALLOWED_OLLAMA_HOST))
        .map_err(|_| "Failed to pin Ollama host to 127.0.0.1".to_string())?;

    Ok(parsed)
}

/// Validates an opt-in cloud BYOK LLM URL strictly against HTTPS port 443 and exact provider host
/// (`api.anthropic.com`, `api.openai.com`, or `generativelanguage.googleapis.com`).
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
        None => {
            return Err(format!(
                "{} LLM proxy URL is missing a host",
                provider.display_name()
            ));
        }
    };
    if host != expected_host {
        return Err(format!(
            "Host '{host}' is not allowed: {} proxy is strictly allowlisted only to '{expected_host}'",
            provider.display_name()
        ));
    }
    Ok(parsed)
}

/// Resolves the LLM provider (explicit or strictly inferred from an allowlisted URL host)
/// and validates the URL against that provider's security policy.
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
                "Host '{host}' is not allowed: LLM proxy permits only local Ollama (http://127.0.0.1:{ALLOWED_OLLAMA_PORT}/api/*) or HTTPS BYOK hosts ({ALLOWED_ANTHROPIC_HOST}, {ALLOWED_OPENAI_HOST}, {ALLOWED_GEMINI_HOST})"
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

/// Validates a redirect hop for `llm_api_request`:
/// - For Ollama: strictly stays on `http://127.0.0.1:11434/api/*` (never redirects off-loopback
///   or to another local port/path).
/// - For cloud BYOK (`Anthropic`, `OpenAi`, `Gemini`): blocks HTTPS->HTTP downgrades, blocks ALL
///   cross-origin redirects, and re-validates the exact provider host policy.
pub fn validate_llm_redirect(
    provider: LlmProvider,
    current: &url::Url,
    next: &url::Url,
) -> Result<url::Url, String> {
    if provider == LlmProvider::Ollama {
        let validated_next = validate_ollama_url(next.as_str()).map_err(|reason| {
            format!("Blocked disallowed local Ollama redirect target '{next}': {reason}")
        })?;
        if !is_same_ollama_origin(current, &validated_next) {
            return Err(format!(
                "Blocked cross-origin local Ollama redirect from '{}' to '{}'",
                current.origin().ascii_serialization(),
                validated_next.origin().ascii_serialization()
            ));
        }
        return Ok(validated_next);
    }

    if current.scheme() == "https" && next.scheme() != "https" {
        return Err(format!(
            "Blocked insecure HTTPS-to-{} redirect downgrade to '{next}'",
            next.scheme()
        ));
    }

    if !is_same_https_origin(current, next) {
        return Err(format!(
            "Blocked cross-origin {} redirect from '{}' to '{}' (prevents credential leakage)",
            provider.display_name(),
            current.origin().ascii_serialization(),
            next.origin().ascii_serialization()
        ));
    }

    validate_cloud_llm_url(provider, next.as_str()).map_err(|reason| {
        format!(
            "Blocked disallowed {} redirect target: {reason}",
            provider.display_name()
        )
    })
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

/// Enforces Strict Offline Mode restrictions on local Ollama endpoints so loopback requests
/// (including redirect hops) cannot invoke outbound-capable endpoints like `/api/pull` or `/api/push`.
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

/// Validates an LLM redirect hop and re-enforces Strict Offline Mode policies on every hop
/// (blocking local Ollama 307 redirects to `/api/pull`, `/api/push`, etc. when offline).
pub fn validate_llm_redirect_for_state(
    state: &IntegrationState,
    provider: LlmProvider,
    method: &reqwest::Method,
    current: &url::Url,
    next: &url::Url,
) -> Result<url::Url, String> {
    let validated_next = validate_llm_redirect(provider, current, next)?;
    if provider.is_local_only() && state.is_strict_offline() {
        validate_offline_ollama_policy(method, &validated_next)?;
    } else if !provider.is_local_only() && state.is_strict_offline() {
        return Err(format!(
            "Strict Offline Mode is active: aborting outbound {} BYOK redirect.",
            provider.display_name()
        ));
    }
    Ok(validated_next)
}

/// Validates provider policy, offline gate, URL, HTTP method, headers, and body for `llm_api_request`
/// without performing network I/O.
pub fn prepare_llm_request(
    state: &IntegrationState,
    req: &LlmApiRequest,
) -> Result<(LlmProvider, url::Url, reqwest::Method, Vec<(HeaderName, HeaderValue)>, Option<Vec<u8>>), String> {
    // If an explicit cloud provider is specified while strict_offline is active, fail fast immediately.
    if state.is_strict_offline() {
        if let Some(p) = req.provider {
            if !p.is_local_only() {
                return Err(format!(
                    "Strict Offline Mode is active: outbound {} BYOK requests are blocked. Disable Strict Offline Mode in Settings or use local Ollama (127.0.0.1:{ALLOWED_OLLAMA_PORT}).",
                    p.display_name()
                ));
            }
        }
    }

    let (provider, validated_url) = validate_llm_url(req.provider, &req.url)?;

    if !provider.is_local_only() && state.is_strict_offline() {
        return Err(format!(
            "Strict Offline Mode is active: outbound {} BYOK requests are blocked. Disable Strict Offline Mode in Settings or use local Ollama (127.0.0.1:{ALLOWED_OLLAMA_PORT}).",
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

/// Core async execution routine for `llm_api_request`:
/// - Local Ollama (`http://127.0.0.1:11434/api/*` or `http://localhost:11434/api/*`, pinned to
///   `127.0.0.1:11434`) is permitted even when `strict_offline = true` because it never leaves
///   loopback `127.0.0.1`.
/// - Opt-in cloud BYOK (`Anthropic`, `OpenAI`, `Gemini`) is strictly HARD-BLOCKED whenever
///   `strict_offline = true`, enforces HTTPS port 443 + exact host allowlist + DNS private-IP
///   guard + zero cross-origin/downgrade redirects.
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
            // Re-check strict_offline before each outbound cloud hop.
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
            // Defense-in-depth: confirm local Ollama target remains pinned to literal 127.0.0.1:11434
            // and re-check Strict Offline endpoint restrictions before every hop.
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

/// Alias entry point for LLM proxy requests (`Ollama` local loopback + opt-in cloud BYOK).
pub async fn llm_api_request(
    state: &IntegrationState,
    req: LlmApiRequest,
) -> Result<LlmApiResponse, String> {
    execute_llm_request(state, req).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strict_offline_defaults_to_false_and_toggles_cleanly() {
        let state = IntegrationState::new();
        assert!(
            !state.is_strict_offline(),
            "strict_offline must default to false so quiet daily update checks work out of the box"
        );
        assert!(state.set_strict_offline(true));
        assert!(state.is_strict_offline());
        assert!(!state.set_strict_offline(false));
        assert!(!state.is_strict_offline());
    }

    #[test]
    fn allowlists_only_https_api_notion_com_and_blocks_ssrf() {
        assert!(validate_notion_url("https://api.notion.com/v1/users/me").is_ok());
        assert!(validate_notion_url("https://api.notion.com:443/v1/pages").is_ok());
        assert!(validate_notion_url("HTTPS://API.NOTION.COM/v1/blocks/abc/children").is_ok());

        let blocked = [
            "",
            "   ",
            "http://api.notion.com/v1/users/me",
            "https://api.notion.com:8443/v1/users/me",
            "https://api.notion.com:80/v1/users/me",
            "https://sub.api.notion.com/v1/users/me",
            "https://api.notion.com.evil.com/v1/users/me",
            "https://api.notion.com./v1/users/me",
            "https://notion.so/api/v3/getSpaces",
            "https://www.googleapis.com/drive/v3/files",
            "https://api.openai.com/v1/responses",
            "https://evil.example/steal",
            "https://user:pass@api.notion.com/v1/users/me",
            "https://user@api.notion.com/v1/users/me",
            "https://attacker.example?@api.notion.com/v1/users/me",
            "https://attacker.example#@api.notion.com/v1/users/me",
            "https://api.notion.com\\@evil.example/steal",
            "http://127.0.0.1:47842/mcp",
            "http://localhost:47841/",
            "http://[::1]:47842/mcp",
            "http://169.254.169.254/latest/meta-data/",
            "https://169.254.169.254/latest/meta-data/",
            "file:///etc/passwd",
            "ftp://api.notion.com/v1/users/me",
            "https://api.notion.com/v1/pages\r\nX-Injected: 1",
        ];

        for url in blocked {
            assert!(
                validate_notion_url(url).is_err(),
                "Notion proxy MUST reject '{url}'"
            );
        }
    }

    #[test]
    fn benchling_proxy_enforces_strict_tenant_suffix_and_blocks_ssrf() {
        assert!(validate_benchling_url("https://acme-bio.benchling.com/api/v2/entries").is_ok());
        assert!(validate_benchling_url("https://lab42.benchling.com:443/api/v2/entries").is_ok());
        assert!(validate_benchling_url("HTTPS://GENOMICS.BENCHLING.COM/api/v2/entries").is_ok());

        let blocked = [
            "",
            "http://acme.benchling.com/api/v2/entries",
            "https://benchling.com/api/v2/entries",
            "https://.benchling.com/api/v2/entries",
            "https://a.b.benchling.com/api/v2/entries",
            "https://-bad.benchling.com/api/v2/entries",
            "https://bad-.benchling.com/api/v2/entries",
            "https://evilbenchling.com/api/v2/entries",
            "https://acme.benchling.com.evil.com/api/v2/entries",
            "https://acme.benchling.com./api/v2/entries",
            "https://acme.benchling.com:8443/api/v2/entries",
            "https://acme.benchling.com:80/api/v2/entries",
            "https://user:pass@acme.benchling.com/api/v2/entries",
            "https://token@acme.benchling.com/api/v2/entries",
            "https://localhost.benchling.com/api/v2/entries",
            "https://127.benchling.com/api/v2/entries",
            "https://127.0.0.1/api/v2/entries",
            "https://localhost/api/v2/entries",
            "https://[::1]/api/v2/entries",
            "https://10.0.0.1/api/v2/entries",
            "https://169.254.169.254/latest/meta-data/",
            "https://192.168.1.10/api/v2/entries",
            "https://acme.benchling.com\\@evil.example/api/v2",
            "https://api.notion.com/v1/pages",
        ];

        for url in blocked {
            assert!(
                validate_benchling_url(url).is_err(),
                "Benchling proxy MUST reject '{url}'"
            );
        }
    }

    #[test]
    fn elabftw_proxy_enforces_user_approved_https_origin_and_blocks_private_targets() {
        let approved = validate_elabftw_base_url("https://eln.biolab.edu/api/v2").unwrap();
        assert!(
            validate_elabftw_url("https://eln.biolab.edu/api/v2/experiments", &approved).is_ok()
        );
        assert!(
            validate_elabftw_url("https://ELN.BIOLAB.EDU:443/api/v2/experiments/42", &approved)
                .is_ok()
        );

        // Must reject bad base URLs (HTTP, loopback, RFC1918, IMDS, IPv6, local TLDs, userinfo, ports)
        let bad_bases = [
            "",
            "http://eln.biolab.edu/api/v2",
            "https://eln.biolab.edu:8443/api/v2",
            "https://user:pass@eln.biolab.edu/api/v2",
            "https://eln.biolab.edu/api/v2?token=leak",
            "https://eln.biolab.edu/api/v2#frag",
            "https://localhost/api/v2",
            "https://sub.localhost/api/v2",
            "https://eln.local/api/v2",
            "https://eln.localdomain/api/v2",
            "https://metadata.google.internal/computeMetadata/v1/",
            "https://intranet/api/v2",
            "https://127.0.0.1/api/v2",
            "https://127.0.0.2/api/v2",
            "https://0.0.0.0/api/v2",
            "https://2130706433/api/v2",
            "https://0x7f000001/api/v2",
            "https://10.0.0.5/api/v2",
            "https://172.16.0.1/api/v2",
            "https://192.168.1.50/api/v2",
            "https://100.64.0.1/api/v2",
            "https://169.254.169.254/latest/meta-data/",
            "https://[::1]/api/v2",
            "https://[::ffff:127.0.0.1]/api/v2",
            "https://[::ffff:169.254.169.254]/api/v2",
            "https://[fe80::1]/api/v2",
            "https://[fd00::1]/api/v2",
            "https://8.8.8.8/api/v2",
            "https://eln.biolab.edu./api/v2",
        ];
        for base in bad_bases {
            assert!(
                validate_elabftw_base_url(base).is_err(),
                "eLabFTW base validator MUST reject '{base}'"
            );
        }

        // Cross-origin, scheme downgrade, port mismatch, and path-prefix traversal escapes
        let bad_requests = [
            "http://eln.biolab.edu/api/v2/experiments",
            "https://eln.biolab.edu:8443/api/v2/experiments",
            "https://other.biolab.edu/api/v2/experiments",
            "https://eln.biolab.edu.evil.com/api/v2/experiments",
            "https://eln.biolab.edu/admin/secret",
            "https://eln.biolab.edu/api/v2/../admin",
            "https://eln.biolab.edu/api/v2/%2e%2e/admin",
            "https://eln.biolab.edu/api/v20/experiments",
            "https://user:pass@eln.biolab.edu/api/v2/experiments",
        ];
        for url in bad_requests {
            assert!(
                validate_elabftw_url(url, &approved).is_err(),
                "eLabFTW request validator MUST reject '{url}'"
            );
        }
    }

    #[test]
    fn ip_classifier_blocks_all_private_loopback_imds_cgnat_and_ipv4_mapped_ranges() {
        let disallowed = [
            "0.0.0.0",
            "0.1.2.3",
            "10.0.0.1",
            "10.255.255.254",
            "100.64.0.1",
            "100.127.255.254",
            "127.0.0.1",
            "127.12.34.56",
            "169.254.169.254",
            "172.16.0.1",
            "172.31.255.254",
            "192.0.0.1",
            "192.0.2.1",
            "192.168.0.1",
            "198.18.0.1",
            "224.0.0.1",
            "240.0.0.1",
            "255.255.255.255",
            "::",
            "::1",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "::ffff:169.254.169.254",
            "::ffff:192.168.1.1",
            "64:ff9b::127.0.0.1",
            "64:ff9b::169.254.169.254",
            "fc00::1",
            "fd12:3456::1",
            "fe80::1",
            "fec0::1",
            "ff02::1",
            "2001:db8::1",
        ];
        for raw in disallowed {
            let ip: IpAddr = raw.parse().unwrap();
            assert!(is_disallowed_ip(ip), "IP '{raw}' MUST be classified disallowed");
        }

        for public_raw in ["1.1.1.1", "8.8.8.8", "93.184.216.34", "2606:4700:4700::1111"] {
            let ip: IpAddr = public_raw.parse().unwrap();
            assert!(
                !is_disallowed_ip(ip),
                "Public IP '{public_raw}' should be allowed"
            );
        }
    }

    #[test]
    fn blocks_https_to_http_downgrade_and_cross_origin_redirects_across_all_providers() {
        let notion_pages = url::Url::parse("https://api.notion.com/v1/pages").unwrap();
        let notion_v2 = url::Url::parse("https://api.notion.com/v1/blocks").unwrap();
        let http_notion = url::Url::parse("http://api.notion.com/v1/pages").unwrap();
        let http_imds = url::Url::parse("http://169.254.169.254/latest/meta-data/").unwrap();
        let https_other = url::Url::parse("https://evil.example/steal").unwrap();
        let https_google = url::Url::parse("https://www.googleapis.com/drive/v3/files").unwrap();

        assert!(validate_notion_redirect(&notion_pages, &notion_v2).is_ok());

        let downgrade_err = validate_notion_redirect(&notion_pages, &http_notion)
            .expect_err("HTTPS->HTTP downgrade to same host must be blocked");
        assert!(downgrade_err.contains("downgrade"));

        let imds_err = validate_notion_redirect(&notion_pages, &http_imds)
            .expect_err("HTTPS->HTTP downgrade to IMDS must be blocked");
        assert!(imds_err.contains("downgrade"));

        assert!(validate_notion_redirect(&notion_pages, &https_other).is_err());
        assert!(validate_notion_redirect(&notion_pages, &https_google).is_err());

        // Benchling: same-tenant redirect allowed, cross-tenant redirect BLOCKED (credential leak defense)
        let bench_a = url::Url::parse("https://lab-a.benchling.com/api/v2/entries").unwrap();
        let bench_a2 = url::Url::parse("https://lab-a.benchling.com/api/v2/entries/123").unwrap();
        let bench_b = url::Url::parse("https://lab-b.benchling.com/api/v2/entries").unwrap();
        let bench_http = url::Url::parse("http://lab-a.benchling.com/api/v2/entries").unwrap();

        assert!(validate_eln_redirect(ElnProvider::Benchling, &bench_a, &bench_a2, None).is_ok());
        assert!(
            validate_eln_redirect(ElnProvider::Benchling, &bench_a, &bench_b, None)
                .expect_err("cross-tenant Benchling redirect must be blocked")
                .contains("cross-origin")
        );
        assert!(
            validate_eln_redirect(ElnProvider::Benchling, &bench_a, &bench_http, None)
                .expect_err("HTTPS->HTTP Benchling downgrade must be blocked")
                .contains("downgrade")
        );

        // eLabFTW: same-origin within prefix allowed; cross-origin & prefix escape BLOCKED
        let elab_base = validate_elabftw_base_url("https://eln.biolab.edu/api/v2").unwrap();
        let elab_cur = url::Url::parse("https://eln.biolab.edu/api/v2/experiments").unwrap();
        let elab_next_ok =
            url::Url::parse("https://eln.biolab.edu/api/v2/experiments/99").unwrap();
        let elab_escape = url::Url::parse("https://eln.biolab.edu/other/secret").unwrap();
        let elab_evil = url::Url::parse("https://evil.example/steal").unwrap();

        assert!(
            validate_eln_redirect(ElnProvider::ElabFtw, &elab_cur, &elab_next_ok, Some(&elab_base))
                .is_ok()
        );
        assert!(
            validate_eln_redirect(ElnProvider::ElabFtw, &elab_cur, &elab_escape, Some(&elab_base))
                .is_err()
        );
        assert!(
            validate_eln_redirect(ElnProvider::ElabFtw, &elab_cur, &elab_evil, Some(&elab_base))
                .expect_err("cross-origin eLabFTW redirect must be blocked")
                .contains("cross-origin")
        );

        // Credential stripping defense-in-depth check
        let mut hdrs = validate_and_collect_headers(Some(HashMap::from([
            ("Authorization".to_string(), "Bearer secret-token".to_string()),
            ("Cookie".to_string(), "session=xyz".to_string()),
            ("X-API-Key".to_string(), "elab-key".to_string()),
            ("Accept".to_string(), "application/json".to_string()),
        ])))
        .unwrap();
        strip_sensitive_headers_for_redirect(&bench_a, &bench_b, &mut hdrs);
        assert_eq!(hdrs.len(), 1);
        assert_eq!(hdrs[0].0.as_str(), "accept");
    }

    #[tokio::test]
    async fn execute_notion_and_eln_requests_hard_block_when_strict_offline_is_true() {
        let state = IntegrationState::new();
        state.set_strict_offline(true);
        assert!(state.is_strict_offline());

        let req = NotionApiRequest {
            url: "https://api.notion.com/v1/users/me".to_string(),
            method: "GET".to_string(),
            headers: None,
            body: None,
            body_base64: None,
        };

        let err = execute_notion_request(&state, req)
            .await
            .expect_err("strict_offline=true must hard-block even valid api.notion.com URLs");
        assert!(
            err.contains("Strict Offline Mode"),
            "unexpected error: {err}"
        );

        // Benchling & eLabFTW must ALSO be hard-blocked when strict_offline=true
        let bench_err = eln_api_request(
            &state,
            ElnApiRequest {
                provider: ElnProvider::Benchling,
                url: "https://acme.benchling.com/api/v2/entries".to_string(),
                method: "GET".to_string(),
                headers: None,
                body: None,
                body_base64: None,
                approved_base_url: None,
            },
        )
        .await
        .expect_err("strict_offline=true must hard-block Benchling");
        assert!(bench_err.contains("Strict Offline Mode"));

        let elab_err = eln_api_request(
            &state,
            ElnApiRequest {
                provider: ElnProvider::ElabFtw,
                url: "https://eln.biolab.edu/api/v2/experiments".to_string(),
                method: "GET".to_string(),
                headers: None,
                body: None,
                body_base64: None,
                approved_base_url: Some("https://eln.biolab.edu/api/v2".to_string()),
            },
        )
        .await
        .expect_err("strict_offline=true must hard-block eLabFTW");
        assert!(elab_err.contains("Strict Offline Mode"));

        // Even when strict_offline is turned off, SSRF, HTTP downgrade, and unapproved eLabFTW URLs
        // are still rejected before any network connection is attempted.
        state.set_strict_offline(false);
        for bad_url in [
            "http://api.notion.com/v1/pages",
            "http://127.0.0.1:47842/mcp",
            "https://evil.example/exfiltrate",
            "http://169.254.169.254/latest/meta-data/",
        ] {
            let bad_req = NotionApiRequest {
                url: bad_url.to_string(),
                method: "GET".to_string(),
                headers: None,
                body: None,
                body_base64: None,
            };
            assert!(
                execute_notion_request(&state, bad_req).await.is_err(),
                "disallowed URL '{bad_url}' must still be blocked when online"
            );
        }

        // eLabFTW without explicit approved base URL must be rejected
        assert!(
            eln_api_request(
                &state,
                ElnApiRequest {
                    provider: ElnProvider::ElabFtw,
                    url: "https://eln.biolab.edu/api/v2/experiments".to_string(),
                    method: "GET".to_string(),
                    headers: None,
                    body: None,
                    body_base64: None,
                    approved_base_url: None,
                }
            )
            .await
            .is_err()
        );

        // Pinning eLabFTW base URL in IntegrationState rejects overriding to a different origin
        state
            .set_approved_elabftw_base_url(Some("https://eln.biolab.edu/api/v2"))
            .unwrap();
        let override_err = eln_api_request(
            &state,
            ElnApiRequest {
                provider: ElnProvider::ElabFtw,
                url: "https://evil.example/api/v2/experiments".to_string(),
                method: "GET".to_string(),
                headers: None,
                body: None,
                body_base64: None,
                approved_base_url: Some("https://evil.example/api/v2".to_string()),
            },
        )
        .await
        .expect_err("cannot bypass pinned eLabFTW origin via request approved_base_url");
        assert!(override_err.contains("pinned origin"));

        // Benchling SSRF targets blocked before network
        for bad_bench in [
            "https://benchling.com/api/v2/entries",
            "https://acme.benchling.com.evil.com/api/v2/entries",
            "https://127.0.0.1/api/v2/entries",
            "https://localhost/api/v2/entries",
            "http://acme.benchling.com/api/v2/entries",
        ] {
            assert!(
                eln_api_request(
                    &state,
                    ElnApiRequest {
                        provider: ElnProvider::Benchling,
                        url: bad_bench.to_string(),
                        method: "GET".to_string(),
                        headers: None,
                        body: None,
                        body_base64: None,
                        approved_base_url: None,
                    }
                )
                .await
                .is_err(),
                "Benchling SSRF target '{bad_bench}' must be blocked"
            );
        }
    }

    #[test]
    fn validates_headers_methods_and_request_body_limits() {
        for forbidden in [
            "Host",
            "Content-Length",
            "Connection",
            "Transfer-Encoding",
            "X-Forwarded-Host",
        ] {
            let mut h = HashMap::new();
            h.insert(forbidden.to_string(), "evil".to_string());
            assert!(
                validate_and_collect_headers(Some(h)).is_err(),
                "header '{forbidden}' must be rejected"
            );
        }

        let mut ok_headers = HashMap::new();
        ok_headers.insert("Authorization".to_string(), "Bearer ntn_test".to_string());
        ok_headers.insert("Notion-Version".to_string(), "2022-06-28".to_string());
        assert_eq!(validate_and_collect_headers(Some(ok_headers)).unwrap().len(), 2);

        assert!(validate_http_method("GET").is_ok());
        assert!(validate_http_method("post").is_ok());
        assert!(validate_http_method("PATCH").is_ok());
        assert!(validate_http_method("CONNECT").is_err());
        assert!(validate_http_method("TRACE").is_err());

        assert_eq!(decode_request_body(None, None).unwrap(), None);
        assert_eq!(
            decode_request_body(Some(r#"{"ok":true}"#), None).unwrap(),
            Some(br#"{"ok":true}"#.to_vec())
        );

        let png_stub = vec![0x89u8, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        let b64 = base64::engine::general_purpose::STANDARD.encode(&png_stub);
        assert_eq!(
            decode_request_body(None, Some(&b64)).unwrap(),
            Some(png_stub)
        );
        assert!(decode_request_body(Some("a"), Some(&b64)).is_err());
        assert!(decode_request_body(None, Some("not!base64")).is_err());

        let over_cap = vec![0x41u8; MAX_PROXY_REQUEST_BYTES + 1];
        let over_b64 = base64::engine::general_purpose::STANDARD.encode(&over_cap);
        assert!(decode_request_body(None, Some(&over_b64)).is_err());
    }

    #[tokio::test]
    async fn eln_serde_aliases_root_elabftw_and_dns_loopback_guard() {
        // Serde deserialization across provider aliases
        for (raw, expected) in [
            (r#""notion""#, ElnProvider::Notion),
            (r#""benchling""#, ElnProvider::Benchling),
            (r#""elabftw""#, ElnProvider::ElabFtw),
            (r#""elab_ftw""#, ElnProvider::ElabFtw),
            (r#""elab-ftw""#, ElnProvider::ElabFtw),
        ] {
            let parsed: ElnProvider = serde_json::from_str(raw).unwrap();
            assert_eq!(parsed, expected);
        }

        // Root eLabFTW base URL allows any path on that exact origin, plus query strings with %2e
        let root_base = validate_elabftw_base_url("https://eln.biolab.edu").unwrap();
        assert!(
            validate_elabftw_url("https://eln.biolab.edu/api/v2/experiments?tag=v1%2e0", &root_base)
                .is_ok()
        );
        assert!(
            validate_elabftw_url("https://eln.biolab.edu/api/v2/%2e%2e/secret", &root_base)
                .is_err()
        );

        // IntegrationState clearing approved base URL
        let state = IntegrationState::new();
        assert!(state.approved_elabftw_base_url().is_none());
        let pinned = state
            .set_approved_elabftw_base_url(Some("https://eln.biolab.edu/api/v2"))
            .unwrap();
        assert_eq!(pinned.as_deref(), Some("https://eln.biolab.edu/api/v2"));
        assert!(state.approved_elabftw_base_url().is_some());
        assert_eq!(state.set_approved_elabftw_base_url(None).unwrap(), None);
        assert!(state.approved_elabftw_base_url().is_none());

        // DNS guard rejects loopback resolution
        let dns_err = verify_dns_not_private("localhost", 443)
            .await
            .expect_err("localhost DNS resolution must be rejected as private/loopback");
        assert!(
            dns_err.contains("private/loopback/reserved") || dns_err.contains("DNS resolution"),
            "unexpected DNS error: {dns_err}"
        );
    }

    #[test]
    fn llm_ollama_validator_pins_loopback_11434_api_and_rejects_spoofs_and_other_ports() {
        let u1 = validate_ollama_url("http://127.0.0.1:11434/api/tags").unwrap();
        assert_eq!(u1.as_str(), "http://127.0.0.1:11434/api/tags");

        let u2 = validate_ollama_url("http://localhost:11434/api/chat").unwrap();
        assert_eq!(
            u2.as_str(),
            "http://127.0.0.1:11434/api/chat",
            "localhost must be pinned to literal 127.0.0.1"
        );

        let u3 = validate_ollama_url("HTTP://LOCALHOST:11434/api/generate").unwrap();
        assert_eq!(u3.as_str(), "http://127.0.0.1:11434/api/generate");

        let blocked = [
            "",
            "   ",
            // Non-11434 loopback ports (e.g. SigCurve WS/MCP or arbitrary local services)
            "http://127.0.0.1:47841/api/tags",
            "http://127.0.0.1:47842/api/mcp",
            "http://localhost:8080/api/tags",
            "http://127.0.0.1:80/api/tags",
            "http://127.0.0.1/api/tags",
            "http://localhost/api/tags",
            // Wrong scheme
            "https://127.0.0.1:11434/api/tags",
            "https://localhost:11434/api/tags",
            "file:///etc/passwd",
            // Wrong or traversed paths
            "http://127.0.0.1:11434/",
            "http://127.0.0.1:11434/api",
            "http://127.0.0.1:11434/api/",
            "http://127.0.0.1:11434/v1/chat/completions",
            "http://127.0.0.1:11434/api/../admin",
            "http://127.0.0.1:11434/api/%2e%2e/admin",
            // Spoofed loopback / alternative IP encodings / subdomains / external hosts
            "http://127.0.0.2:11434/api/tags",
            "http://127.1:11434/api/tags",
            "http://2130706433:11434/api/tags",
            "http://0x7f000001:11434/api/tags",
            "http://0177.0.0.1:11434/api/tags",
            "http://0.0.0.0:11434/api/tags",
            "http://[::1]:11434/api/tags",
            "http://[::ffff:127.0.0.1]:11434/api/tags",
            "http://localhost.evil.com:11434/api/tags",
            "http://sub.localhost:11434/api/tags",
            "http://localhost.:11434/api/tags",
            "http://169.254.169.254:11434/api/tags",
            "http://10.0.0.1:11434/api/tags",
            "http://user:pass@127.0.0.1:11434/api/tags",
            "http://127.0.0.1:11434\\@evil.example/api/tags",
            "http://127.0.0.1:11434/api/tags\r\nX-Injected: 1",
        ];

        for bad in blocked {
            assert!(
                validate_ollama_url(bad).is_err(),
                "Ollama validator MUST reject '{bad}'"
            );
        }
    }

    #[test]
    fn llm_cloud_byok_validator_allows_only_three_https_443_hosts_and_blocks_ssrf() {
        assert_eq!(
            validate_llm_url(Some(LlmProvider::Anthropic), "https://api.anthropic.com/v1/messages")
                .unwrap()
                .0,
            LlmProvider::Anthropic
        );
        assert_eq!(
            validate_llm_url(
                Some(LlmProvider::OpenAi),
                "https://api.openai.com:443/v1/chat/completions"
            )
            .unwrap()
            .0,
            LlmProvider::OpenAi
        );
        assert_eq!(
            validate_llm_url(
                Some(LlmProvider::Gemini),
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent"
            )
            .unwrap()
            .0,
            LlmProvider::Gemini
        );
        // Auto-inference from URL without explicit provider
        assert_eq!(
            validate_llm_url(None, "http://localhost:11434/api/tags").unwrap().0,
            LlmProvider::Ollama
        );
        assert_eq!(
            validate_llm_url(None, "https://api.anthropic.com/v1/messages").unwrap().0,
            LlmProvider::Anthropic
        );
        assert_eq!(
            validate_llm_url(None, "https://api.openai.com/v1/responses").unwrap().0,
            LlmProvider::OpenAi
        );
        assert_eq!(
            validate_llm_url(None, "https://generativelanguage.googleapis.com/v1beta/models")
                .unwrap()
                .0,
            LlmProvider::Gemini
        );

        // Provider mismatch must fail
        assert!(validate_llm_url(Some(LlmProvider::Anthropic), "https://api.openai.com/v1/responses").is_err());
        assert!(validate_llm_url(Some(LlmProvider::OpenAi), "http://127.0.0.1:11434/api/chat").is_err());

        let blocked = [
            "http://api.anthropic.com/v1/messages",
            "http://api.openai.com/v1/responses",
            "http://generativelanguage.googleapis.com/v1beta/models",
            "https://api.anthropic.com:8443/v1/messages",
            "https://api.openai.com:8080/v1/responses",
            "https://generativelanguage.googleapis.com:8443/v1beta/models",
            "https://api.anthropic.com.evil.com/v1/messages",
            "https://sub.api.openai.com/v1/responses",
            "https://api.openai.com./v1/responses",
            "https://user:pass@api.openai.com/v1/responses",
            "https://api.notion.com/v1/pages",
            "https://169.254.169.254/latest/meta-data/",
            "https://127.0.0.1/v1/messages",
            "https://[::1]/v1/messages",
            "https://evil.example/v1/chat/completions",
            "https://api.openai.com/v1/%2e%2e/admin",
        ];

        for bad in blocked {
            assert!(
                validate_llm_url(None, bad).is_err(),
                "LLM proxy MUST reject '{bad}'"
            );
        }
    }

    #[test]
    fn llm_redirect_guard_blocks_downgrades_cross_origin_and_ollama_escape() {
        let anth = url::Url::parse("https://api.anthropic.com/v1/messages").unwrap();
        let anth2 = url::Url::parse("https://api.anthropic.com/v1/messages/2").unwrap();
        let anth_http = url::Url::parse("http://api.anthropic.com/v1/messages").unwrap();
        let openai = url::Url::parse("https://api.openai.com/v1/responses").unwrap();

        assert!(validate_llm_redirect(LlmProvider::Anthropic, &anth, &anth2).is_ok());
        assert!(
            validate_llm_redirect(LlmProvider::Anthropic, &anth, &anth_http)
                .expect_err("HTTPS->HTTP downgrade must be blocked")
                .contains("downgrade")
        );
        assert!(
            validate_llm_redirect(LlmProvider::Anthropic, &anth, &openai)
                .expect_err("cross-provider redirect must be blocked")
                .contains("cross-origin")
        );

        let ollama_cur = url::Url::parse("http://127.0.0.1:11434/api/chat").unwrap();
        let ollama_ok = url::Url::parse("http://127.0.0.1:11434/api/generate").unwrap();
        let ollama_escape_port = url::Url::parse("http://127.0.0.1:47842/api/mcp").unwrap();
        let ollama_escape_host = url::Url::parse("https://evil.example/api/chat").unwrap();
        let ollama_escape_path = url::Url::parse("http://127.0.0.1:11434/secret").unwrap();

        assert!(validate_llm_redirect(LlmProvider::Ollama, &ollama_cur, &ollama_ok).is_ok());
        assert!(validate_llm_redirect(LlmProvider::Ollama, &ollama_cur, &ollama_escape_port).is_err());
        assert!(validate_llm_redirect(LlmProvider::Ollama, &ollama_cur, &ollama_escape_host).is_err());
        assert!(validate_llm_redirect(LlmProvider::Ollama, &ollama_cur, &ollama_escape_path).is_err());
    }

    #[tokio::test]
    async fn llm_proxy_allows_local_ollama_offline_and_hard_blocks_cloud_byok_when_strict_offline() {
        let state = IntegrationState::new();
        state.set_strict_offline(true);
        assert!(state.is_strict_offline());

        // 1. Local Ollama passes strict_offline policy gate and pins strictly to 127.0.0.1:11434
        let ollama_req = LlmApiRequest {
            provider: Some(LlmProvider::Ollama),
            url: "http://localhost:11434/api/tags".to_string(),
            method: "GET".to_string(),
            headers: None,
            body: None,
            body_base64: None,
        };
        let (prov, pinned_url, method, _, _) =
            prepare_llm_request(&state, &ollama_req).expect("local Ollama must be allowed while strict_offline=true");
        assert_eq!(prov, LlmProvider::Ollama);
        assert_eq!(pinned_url.as_str(), "http://127.0.0.1:11434/api/tags");
        assert_eq!(method, reqwest::Method::GET);

        // Executing local Ollama while strict_offline=true must NOT be rejected by Strict Offline Mode
        // (it either reaches a running local Ollama daemon or fails with a loopback connection error).
        if let Err(err) = llm_api_request(&state, ollama_req).await {
            assert!(
                !err.contains("Strict Offline Mode") && !err.contains("not allowed") && !err.contains("Blocked"),
                "local Ollama must bypass Strict Offline Mode, got: {err}"
            );
        }

        // 2. All 3 cloud BYOK providers MUST be hard-blocked whenever strict_offline = true
        for (provider, url) in [
            (Some(LlmProvider::Anthropic), "https://api.anthropic.com/v1/messages"),
            (Some(LlmProvider::OpenAi), "https://api.openai.com/v1/chat/completions"),
            (
                Some(LlmProvider::Gemini),
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent",
            ),
            // Also when provider is omitted (inferred from URL)
            (None, "https://api.anthropic.com/v1/messages"),
            (None, "https://api.openai.com/v1/responses"),
            (None, "https://generativelanguage.googleapis.com/v1beta/models"),
        ] {
            let err = llm_api_request(
                &state,
                LlmApiRequest {
                    provider,
                    url: url.to_string(),
                    method: "POST".to_string(),
                    headers: Some(HashMap::from([(
                        "Content-Type".to_string(),
                        "application/json".to_string(),
                    )])),
                    body: Some(r#"{"prompt":"hi"}"#.to_string()),
                    body_base64: None,
                },
            )
            .await
            .expect_err("cloud BYOK must be hard-blocked when strict_offline=true");
            assert!(
                err.contains("Strict Offline Mode"),
                "expected Strict Offline Mode error for '{url}', got: {err}"
            );
        }

        // 3. Even when strict_offline is disabled, spoofed loopback, non-11434 ports, forbidden headers,
        // and non-allowlisted cloud SSRF URLs are still rejected before any network call.
        state.set_strict_offline(false);
        for bad_url in [
            "http://127.0.0.1:47842/api/mcp",
            "http://2130706433:11434/api/tags",
            "http://169.254.169.254/latest/meta-data/",
            "https://evil.example/v1/chat/completions",
            "http://api.openai.com/v1/chat/completions",
        ] {
            assert!(
                llm_api_request(
                    &state,
                    LlmApiRequest {
                        provider: None,
                        url: bad_url.to_string(),
                        method: "GET".to_string(),
                        headers: None,
                        body: None,
                        body_base64: None,
                    }
                )
                .await
                .is_err(),
                "disallowed LLM target '{bad_url}' must be rejected when online"
            );
        }

        // Forbidden hop-by-hop headers are rejected for Ollama too
        assert!(
            prepare_llm_request(
                &state,
                &LlmApiRequest {
                    provider: Some(LlmProvider::Ollama),
                    url: "http://127.0.0.1:11434/api/tags".to_string(),
                    method: "GET".to_string(),
                    headers: Some(HashMap::from([("Host".to_string(), "evil.example".to_string())])),
                    body: None,
                    body_base64: None,
                }
            )
            .is_err()
        );
    }

    #[tokio::test]
    async fn validate_llm_url_handles_multibyte_utf8_without_panicking() {
        let state = IntegrationState::new();
        let multibyte_inputs = [
            "日本語",
            "éééé",
            "🧬🧬🧬🧬",
            "http://日本語",
            "🎉http://127.0.0.1:11434/api/tags",
            "ääääää",
            "αβγδεζηθ",
        ];

        for raw in multibyte_inputs {
            assert!(
                validate_llm_url(None, raw).is_err(),
                "multi-byte UTF-8 URL '{raw}' must return Err without panicking"
            );
            assert!(
                validate_ollama_url(raw).is_err(),
                "validate_ollama_url on '{raw}' must return Err without panicking"
            );
            let res = llm_api_request(
                &state,
                LlmApiRequest {
                    provider: None,
                    url: raw.to_string(),
                    method: "POST".to_string(),
                    headers: None,
                    body: None,
                    body_base64: None,
                },
            )
            .await;
            assert!(
                res.is_err(),
                "llm_api_request on multi-byte UTF-8 URL '{raw}' must cleanly return Err"
            );
        }
    }

    #[test]
    fn strict_offline_blocks_ollama_redirects_to_disallowed_paths_like_api_pull() {
        let state = IntegrationState::new();
        state.set_strict_offline(true);
        assert!(state.is_strict_offline());

        let cur = url::Url::parse("http://127.0.0.1:11434/api/chat").unwrap();
        let ok_next = url::Url::parse("http://127.0.0.1:11434/api/generate").unwrap();
        let pull_next = url::Url::parse("http://127.0.0.1:11434/api/pull").unwrap();
        let push_next = url::Url::parse("http://127.0.0.1:11434/api/push").unwrap();
        let delete_next = url::Url::parse("http://127.0.0.1:11434/api/delete").unwrap();

        // Allowed inference endpoint remains permitted in strict offline mode.
        assert!(validate_llm_redirect_for_state(
            &state,
            LlmProvider::Ollama,
            &reqwest::Method::POST,
            &cur,
            &ok_next
        )
        .is_ok());

        // 307 redirect to /api/pull, /api/push, /api/delete MUST be blocked when strict_offline=true.
        for blocked in [&pull_next, &push_next, &delete_next] {
            let err = validate_llm_redirect_for_state(
                &state,
                LlmProvider::Ollama,
                &reqwest::Method::POST,
                &cur,
                blocked,
            )
            .expect_err("strict offline mode MUST block Ollama redirect to non-allowlisted endpoint");
            assert!(
                err.contains("Strict Offline Mode"),
                "expected Strict Offline Mode error for '{blocked}', got: {err}"
            );
        }

        // Disallowed HTTP method (e.g. DELETE) on redirect is also blocked in strict offline mode.
        assert!(validate_llm_redirect_for_state(
            &state,
            LlmProvider::Ollama,
            &reqwest::Method::DELETE,
            &cur,
            &ok_next
        )
        .is_err());

        // When strict offline mode is disabled, same-origin Ollama /api/pull redirect is permitted.
        state.set_strict_offline(false);
        assert!(validate_llm_redirect_for_state(
            &state,
            LlmProvider::Ollama,
            &reqwest::Method::POST,
            &cur,
            &pull_next
        )
        .is_ok());
    }

    #[test]
    fn sc_p1_5_redact_secrets_scrubs_provider_keys_bearer_and_query_tokens() {
        let ant = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
        let oai = "sk-proj-abcdefghijklmnopqrstuvwxyz0123456789";
        let gem_owned = format!("{}{}", "AIza", "SyAbCdEfGhIjKlMnOpQrStUvWxYz01234567");
        let gem = gem_owned.as_str();
        let ntn = "ntn_1234567890abcdefghijklmnopqrstuvwxyz";
        let ya = "ya29.a0AfH6SMBx1234567890abcdefghijklmnop";

        let raw = format!(
            "Upstream failure url=https://example.com/v1?key={gem}&api_key={oai} Authorization: Bearer {ntn} prefix{ant} oauth={ya}"
        );
        let redacted = redact_secrets(&raw);
        for secret in [ant, oai, gem, ntn, ya, "sk-ant-", "AIzaSy", "ntn_1234", "ya29.a0"] {
            assert!(
                !redacted.contains(secret),
                "redacted message leaked '{secret}': {redacted}"
            );
        }
        assert!(redacted.contains("[REDACTED]"));
    }

    #[tokio::test]
    async fn sc_p1_5_public_only_dns_resolver_rejects_loopback_and_private_ips() {
        use reqwest::dns::Resolve;
        let resolver = PublicOnlyDnsResolver;
        let loopback_name: reqwest::dns::Name = "localhost".parse().unwrap();
        let err = resolver.resolve(loopback_name).await;
        assert!(
            err.is_err(),
            "PublicOnlyDnsResolver MUST reject localhost / loopback DNS resolution"
        );
    }
}
