use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use thiserror::Error;
use toml_edit::{Array, DocumentMut, Item, Table};

static INSTALL_SEQ: AtomicU64 = AtomicU64::new(1);

pub const SIGCURVE_WS_PORT: &str = "47841";
pub const SIGCURVE_WS_URL: &str = "ws://127.0.0.1:47841";
pub const SIGCURVE_MCP_URL: &str = "http://127.0.0.1:47842/mcp";

const MD_START_MARKER: &str = "<!-- sigcurve:start -->";
const MD_END_MARKER: &str = "<!-- sigcurve:end -->";

#[derive(Debug, Error)]
pub enum InstallerError {
    #[error("could not resolve home directory")]
    NoHomeDir,
    #[error("failed to parse existing JSON config at {path}: {source}")]
    InvalidJson {
        path: String,
        #[source]
        source: serde_json::Error,
    },
    #[error("existing JSON config at {0} must be a top-level object")]
    JsonNotObject(String),
    #[error("failed to parse existing TOML config at {path}: {source}")]
    InvalidToml {
        path: String,
        #[source]
        source: toml_edit::TomlError,
    },
    #[error("existing TOML config at {0} has non-table 'mcp_servers' entry")]
    TomlNotTable(String),
    #[error("at least one agent target must be specified")]
    EmptyTargets,
    #[error("refusing to follow symlink at {0}")]
    SymlinkNotAllowed(String),
    #[error("target path is not a regular file: {0}")]
    NotARegularFile(String),
    #[error("refusing to overwrite read-only config file: {0}")]
    ReadOnlyTarget(String),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
pub enum AgentTarget {
    ClaudeCode,
    ClaudeDesktop,
    Cursor,
    Windsurf,
    Cline,
    Continue,
    Codex,
    Antigravity,
    Vscode,
    GeminiCli,
    Chatgpt,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ConfigFormat {
    Json,
    Toml,
    Markdown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallReport {
    pub target: AgentTarget,
    pub format: ConfigFormat,
    pub config_path: String,
    pub backup_path: Option<String>,
    pub created: bool,
    pub dry_run: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTargetStatus {
    pub target: AgentTarget,
    pub format: ConfigFormat,
    pub config_path: String,
    pub exists: bool,
    pub configured: bool,
}

impl AgentTarget {
    pub fn all() -> Vec<Self> {
        vec![
            Self::ClaudeCode,
            Self::ClaudeDesktop,
            Self::Cursor,
            Self::Windsurf,
            Self::Cline,
            Self::Continue,
            Self::Codex,
            Self::Antigravity,
            Self::Vscode,
            Self::GeminiCli,
            Self::Chatgpt,
        ]
    }

    pub fn format(&self) -> ConfigFormat {
        match self {
            Self::ClaudeCode
            | Self::ClaudeDesktop
            | Self::Cursor
            | Self::Windsurf
            | Self::Cline
            | Self::Continue
            | Self::Antigravity
            | Self::Vscode
            | Self::GeminiCli => ConfigFormat::Json,
            Self::Codex => ConfigFormat::Toml,
            Self::Chatgpt => ConfigFormat::Markdown,
        }
    }

    /// Resolves the target configuration file path in the current user's standard OS config location.
    pub fn resolve_path(&self) -> Result<PathBuf, InstallerError> {
        let (_, path) = self.resolve_root_and_path(None)?;
        Ok(path)
    }

    #[cfg(test)]
    pub(crate) fn resolve_path_in_dir(&self, base_dir: &Path) -> PathBuf {
        self.resolve_root_and_path(Some(base_dir))
            .expect("base_dir resolution is infallible")
            .1
    }

    /// Returns `(root_dir, target_file_path)` so relative subdirectories beneath `root_dir` can be
    /// checked for symlinks without falsely flagging OS-level prefixes like `/var -> /private/var`.
    fn resolve_root_and_path(
        &self,
        base_dir: Option<&Path>,
    ) -> Result<(PathBuf, PathBuf), InstallerError> {
        if let Some(dir) = base_dir {
            let path = match self {
                Self::ClaudeCode => dir.join("claude-code").join(".claude.json"),
                Self::ClaudeDesktop => {
                    dir.join("claude-desktop").join("claude_desktop_config.json")
                }
                Self::Cursor => dir.join("cursor").join("mcp.json"),
                Self::Windsurf => dir.join("windsurf").join("mcp_config.json"),
                Self::Cline => dir.join("cline").join("cline_mcp_settings.json"),
                Self::Continue => dir.join("continue").join("config.json"),
                Self::Codex => dir.join("codex").join("config.toml"),
                Self::Antigravity => dir.join("antigravity").join("mcp_config.json"),
                Self::Vscode => dir.join("vscode").join("mcp.json"),
                Self::GeminiCli => dir.join("gemini-cli").join("settings.json"),
                Self::Chatgpt => dir.join("chatgpt").join("SIGCURVE_CHATGPT.md"),
            };
            return Ok((dir.to_path_buf(), path));
        }

        let home = home_dir().ok_or(InstallerError::NoHomeDir)?;
        match self {
            Self::ClaudeCode => Ok((home.clone(), home.join(".claude.json"))),
            Self::ClaudeDesktop => {
                let (root, base) = os_app_config_dir(&home);
                Ok((root, base.join("Claude").join("claude_desktop_config.json")))
            }
            Self::Cursor => Ok((home.clone(), home.join(".cursor").join("mcp.json"))),
            Self::Windsurf => Ok((
                home.clone(),
                home.join(".codeium")
                    .join("windsurf")
                    .join("mcp_config.json"),
            )),
            Self::Cline => {
                let (root, base) = os_app_config_dir(&home);
                Ok((
                    root,
                    base.join("Code")
                        .join("User")
                        .join("globalStorage")
                        .join("saoudrizwan.claude-dev")
                        .join("settings")
                        .join("cline_mcp_settings.json"),
                ))
            }
            Self::Continue => Ok((home.clone(), home.join(".continue").join("config.json"))),
            Self::Codex => Ok((home.clone(), home.join(".codex").join("config.toml"))),
            Self::Antigravity => Ok((
                home.clone(),
                home.join(".gemini")
                    .join("antigravity")
                    .join("mcp_config.json"),
            )),
            Self::Vscode => {
                let (root, base) = os_app_config_dir(&home);
                Ok((root, base.join("Code").join("User").join("mcp.json")))
            }
            Self::GeminiCli => Ok((home.clone(), home.join(".gemini").join("settings.json"))),
            Self::Chatgpt => Ok((
                home.clone(),
                home.join(".sigcurve").join("SIGCURVE_CHATGPT.md"),
            )),
        }
    }
}

fn os_app_config_dir(home: &Path) -> (PathBuf, PathBuf) {
    #[cfg(target_os = "macos")]
    {
        (
            home.to_path_buf(),
            home.join("Library").join("Application Support"),
        )
    }
    #[cfg(target_os = "windows")]
    {
        let appdata = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData").join("Roaming"));
        (appdata.clone(), appdata)
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let xdg = xdg_config_home(home);
        (xdg.clone(), xdg)
    }
}

#[cfg_attr(any(target_os = "macos", target_os = "windows"), allow(dead_code))]
fn xdg_config_home(home: &Path) -> PathBuf {
    std::env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".config"))
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn parse_json_root_object(
    existing: Option<&str>,
    path_label: &str,
) -> Result<Map<String, Value>, InstallerError> {
    match existing {
        Some(raw) if !raw.trim().is_empty() => {
            let parsed: Value =
                serde_json::from_str(raw).map_err(|source| InstallerError::InvalidJson {
                    path: path_label.to_string(),
                    source,
                })?;
            match parsed {
                Value::Object(map) => Ok(map),
                _ => Err(InstallerError::JsonNotObject(path_label.to_string())),
            }
        }
        _ => Ok(Map::new()),
    }
}

fn serialize_json_object(
    root_obj: Map<String, Value>,
    path_label: &str,
) -> Result<String, InstallerError> {
    let mut out = serde_json::to_string_pretty(&Value::Object(root_obj)).map_err(|source| {
        InstallerError::InvalidJson {
            path: path_label.to_string(),
            source,
        }
    })?;
    out.push('\n');
    Ok(out)
}

fn sigcurve_env_json() -> Value {
    json!({
        "SIGCURVE_WS_PORT": SIGCURVE_WS_PORT,
        "SIGCURVE_WS_URL": SIGCURVE_WS_URL,
        "SIGCURVE_MCP_URL": SIGCURVE_MCP_URL
    })
}

/// Resolved command & arguments for launching the SigCurve MCP server and CLI.
/// When running inside the Desktop app bundle, points directly at the bundled
/// `resources/mcp/index.mjs` and `resources/cli/index.mjs` via `node`, falling
/// back to PATH-installed `sigcurve-mcp` / `sigcurve` when unbundled.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpLaunchSpec {
    pub command: String,
    pub args: Vec<String>,
    pub cli_command: String,
}

impl Default for McpLaunchSpec {
    fn default() -> Self {
        Self {
            command: "sigcurve-mcp".to_string(),
            args: Vec::new(),
            cli_command: "sigcurve".to_string(),
        }
    }
}

fn find_bundled_resource_file(resource_dir: &Path, sub_rel: &[&str]) -> Option<PathBuf> {
    let mut with_prefix = resource_dir.join("resources");
    for seg in sub_rel {
        with_prefix.push(seg);
    }
    if matches!(fs::metadata(&with_prefix), Ok(m) if m.is_file()) {
        return Some(fs::canonicalize(&with_prefix).unwrap_or(with_prefix));
    }
    let mut direct = resource_dir.to_path_buf();
    for seg in sub_rel {
        direct.push(seg);
    }
    if matches!(fs::metadata(&direct), Ok(m) if m.is_file()) {
        return Some(fs::canonicalize(&direct).unwrap_or(direct));
    }
    None
}

/// Resolves the Desktop app's bundled `resources/mcp/index.mjs` and `resources/cli/index.mjs`
/// (falling back to PATH `sigcurve-mcp` / `sigcurve` when not present).
pub fn resolve_launch_spec(resource_dir: Option<&Path>) -> McpLaunchSpec {
    let mut spec = McpLaunchSpec::default();
    if let Some(res_dir) = resource_dir {
        if let Some(mcp_path) = find_bundled_resource_file(res_dir, &["mcp", "index.mjs"]) {
            spec.command = "node".to_string();
            spec.args = vec![mcp_path.display().to_string()];
        }
        if let Some(cli_path) = find_bundled_resource_file(res_dir, &["cli", "index.mjs"]) {
            spec.cli_command = format!("node \"{}\"", cli_path.display());
        }
    }
    spec
}

/// Non-destructively merges `servers.sigcurve` into VS Code's `mcp.json`, preserving all other entries.
pub fn merge_vscode_mcp_config(
    existing: Option<&str>,
    path_label: &str,
) -> Result<String, InstallerError> {
    merge_vscode_mcp_config_with_spec(existing, path_label, &McpLaunchSpec::default())
}

pub fn merge_vscode_mcp_config_with_spec(
    existing: Option<&str>,
    path_label: &str,
    spec: &McpLaunchSpec,
) -> Result<String, InstallerError> {
    let mut root_obj = parse_json_root_object(existing, path_label)?;

    let servers_entry = root_obj
        .entry("servers".to_string())
        .or_insert_with(|| Value::Object(Map::new()));

    if !servers_entry.is_object() {
        return Err(InstallerError::JsonNotObject(format!(
            "{path_label} (servers)"
        )));
    }

    let servers_map = servers_entry.as_object_mut().unwrap();
    servers_map.insert(
        "sigcurve".to_string(),
        json!({
            "type": "stdio",
            "command": spec.command,
            "args": spec.args,
            "env": sigcurve_env_json()
        }),
    );

    serialize_json_object(root_obj, path_label)
}

/// Non-destructively merges `mcpServers.sigcurve` into Cline's `cline_mcp_settings.json`,
/// preserving existing entries and including Cline's `disabled`/`autoApprove` fields.
pub fn merge_cline_mcp_config(
    existing: Option<&str>,
    path_label: &str,
) -> Result<String, InstallerError> {
    merge_cline_mcp_config_with_spec(existing, path_label, &McpLaunchSpec::default())
}

pub fn merge_cline_mcp_config_with_spec(
    existing: Option<&str>,
    path_label: &str,
    spec: &McpLaunchSpec,
) -> Result<String, InstallerError> {
    let mut root_obj = parse_json_root_object(existing, path_label)?;

    let servers_entry = root_obj
        .entry("mcpServers".to_string())
        .or_insert_with(|| Value::Object(Map::new()));

    if !servers_entry.is_object() {
        return Err(InstallerError::JsonNotObject(format!(
            "{path_label} (mcpServers)"
        )));
    }

    let servers_map = servers_entry.as_object_mut().unwrap();
    servers_map.insert(
        "sigcurve".to_string(),
        json!({
            "command": spec.command,
            "args": spec.args,
            "env": sigcurve_env_json(),
            "disabled": false,
            "autoApprove": []
        }),
    );

    serialize_json_object(root_obj, path_label)
}

/// Non-destructively merges `sigcurve` into Continue's `~/.continue/config.json`.
/// Supports Continue's standard `mcpServers` array format (replacing any existing `"sigcurve"` entry
/// in-place) as well as object-keyed `mcpServers` maps if already present.
pub fn merge_continue_mcp_config(
    existing: Option<&str>,
    path_label: &str,
) -> Result<String, InstallerError> {
    merge_continue_mcp_config_with_spec(existing, path_label, &McpLaunchSpec::default())
}

pub fn merge_continue_mcp_config_with_spec(
    existing: Option<&str>,
    path_label: &str,
    spec: &McpLaunchSpec,
) -> Result<String, InstallerError> {
    let mut root_obj = parse_json_root_object(existing, path_label)?;

    let entry_obj = json!({
        "name": "sigcurve",
        "command": spec.command,
        "args": spec.args,
        "env": sigcurve_env_json()
    });

    match root_obj.get_mut("mcpServers") {
        None => {
            root_obj.insert("mcpServers".to_string(), Value::Array(vec![entry_obj]));
        }
        Some(Value::Array(arr)) => {
            if let Some(pos) = arr.iter().position(|item| {
                item.get("name")
                    .and_then(|v| v.as_str())
                    .map(|n| n.eq_ignore_ascii_case("sigcurve"))
                    .unwrap_or(false)
            }) {
                arr[pos] = entry_obj;
            } else {
                arr.push(entry_obj);
            }
        }
        Some(Value::Object(map)) => {
            map.insert(
                "sigcurve".to_string(),
                json!({
                    "command": spec.command,
                    "args": spec.args,
                    "env": sigcurve_env_json()
                }),
            );
        }
        Some(_) => {
            return Err(InstallerError::JsonNotObject(format!(
                "{path_label} (mcpServers)"
            )));
        }
    }

    serialize_json_object(root_obj, path_label)
}

/// Non-destructively merges `mcpServers.sigcurve` into a JSON object string (Claude Code,
/// Claude Desktop, Cursor, Windsurf, Antigravity, Gemini CLI), preserving all existing top-level
/// keys and all other entries inside `mcpServers`.
pub fn merge_json_mcp_config(
    existing: Option<&str>,
    path_label: &str,
) -> Result<String, InstallerError> {
    merge_json_mcp_config_with_spec(existing, path_label, &McpLaunchSpec::default())
}

pub fn merge_json_mcp_config_with_spec(
    existing: Option<&str>,
    path_label: &str,
    spec: &McpLaunchSpec,
) -> Result<String, InstallerError> {
    let mut root_obj = parse_json_root_object(existing, path_label)?;

    let servers_entry = root_obj
        .entry("mcpServers".to_string())
        .or_insert_with(|| Value::Object(Map::new()));

    if !servers_entry.is_object() {
        return Err(InstallerError::JsonNotObject(format!(
            "{path_label} (mcpServers)"
        )));
    }

    let servers_map = servers_entry.as_object_mut().unwrap();
    servers_map.insert(
        "sigcurve".to_string(),
        json!({
            "command": spec.command,
            "args": spec.args,
            "env": sigcurve_env_json()
        }),
    );

    serialize_json_object(root_obj, path_label)
}

/// Non-destructively merges `[mcp_servers.sigcurve]` into a TOML document (OpenAI Codex),
/// preserving all comments, formatting, top-level keys, and other MCP server entries.
pub fn merge_toml_codex_config(
    existing: Option<&str>,
    path_label: &str,
) -> Result<String, InstallerError> {
    merge_toml_codex_config_with_spec(existing, path_label, &McpLaunchSpec::default())
}

pub fn merge_toml_codex_config_with_spec(
    existing: Option<&str>,
    path_label: &str,
    spec: &McpLaunchSpec,
) -> Result<String, InstallerError> {
    let mut doc: DocumentMut = match existing {
        Some(raw) if !raw.trim().is_empty() => {
            raw.parse::<DocumentMut>()
                .map_err(|source| InstallerError::InvalidToml {
                    path: path_label.to_string(),
                    source,
                })?
        }
        _ => DocumentMut::new(),
    };

    if !doc.contains_key("mcp_servers") {
        let mut servers = Table::new();
        servers.set_implicit(true);
        doc["mcp_servers"] = Item::Table(servers);
    }

    let servers_table = doc
        .get_mut("mcp_servers")
        .and_then(|item| item.as_table_mut())
        .ok_or_else(|| InstallerError::TomlNotTable(path_label.to_string()))?;

    let mut sigcurve = Table::new();
    sigcurve["command"] = toml_edit::value(spec.command.as_str());
    let mut args = Array::new();
    for a in &spec.args {
        args.push(a.as_str());
    }
    sigcurve["args"] = toml_edit::value(args);

    let mut env_tbl = Table::new();
    env_tbl["SIGCURVE_WS_PORT"] = toml_edit::value(SIGCURVE_WS_PORT);
    env_tbl["SIGCURVE_WS_URL"] = toml_edit::value(SIGCURVE_WS_URL);
    env_tbl["SIGCURVE_MCP_URL"] = toml_edit::value(SIGCURVE_MCP_URL);
    sigcurve["env"] = Item::Table(env_tbl);

    servers_table.insert("sigcurve", Item::Table(sigcurve));

    let mut rendered = doc.to_string();
    if !rendered.ends_with('\n') {
        rendered.push('\n');
    }
    Ok(rendered)
}

/// Non-destructively merges a delimited SigCurve MCP / CLI block into a Markdown file
/// (used for ChatGPT connector instructions). Re-running replaces only the
/// `<!-- sigcurve:start --> ... <!-- sigcurve:end -->` region while keeping all user text intact.
pub fn merge_markdown_config(existing: Option<&str>) -> String {
    merge_markdown_config_with_spec(existing, &McpLaunchSpec::default())
}

pub fn merge_markdown_config_with_spec(existing: Option<&str>, spec: &McpLaunchSpec) -> String {
    let cli_cmd = &spec.cli_command;
    let section = format!(
        "{MD_START_MARKER}\n\
## SigCurve Local MCP & CLI Connector\n\n\
- **Streamable HTTP MCP Endpoint**: `{SIGCURVE_MCP_URL}` (Bearer token required; auto-generated at `~/.sigcurve/mcp-http.token` or set `SIGCURVE_MCP_TOKEN`)\n\
- **Start MCP HTTP Server**: `{cli_cmd} mcp --http --port 47842`\n\
- **Live Canvas Bridge**: `{SIGCURVE_WS_URL}` (`SIGCURVE_WS_PORT={SIGCURVE_WS_PORT}`, localhost-only, strict Origin/Host validation)\n\
- **CLI Quickstart**: `{cli_cmd} inspect <file.sigcurve.json> --json`\n\
{MD_END_MARKER}"
    );

    let raw = match existing {
        Some(s) if !s.trim().is_empty() => s,
        _ => return format!("{section}\n"),
    };

    if let (Some(start_idx), Some(end_rel)) = (raw.find(MD_START_MARKER), raw.find(MD_END_MARKER)) {
        if end_rel >= start_idx {
            let after_end = end_rel + MD_END_MARKER.len();
            let prefix = &raw[..start_idx];
            let suffix = &raw[after_end..];
            let mut combined = format!("{prefix}{section}{suffix}");
            if !combined.ends_with('\n') {
                combined.push('\n');
            }
            return combined;
        }
    }

    let trimmed = raw.trim_end();
    format!("{trimmed}\n\n{section}\n")
}

/// Rejects symlinks in any relative subdirectory between `root` and `target`'s parent.
fn ensure_no_symlink_subdirs(root: &Path, target: &Path) -> Result<(), InstallerError> {
    let parent = match target.parent() {
        Some(p) => p,
        None => return Ok(()),
    };
    let rel = match parent.strip_prefix(root) {
        Ok(r) => r,
        Err(_) => return Ok(()),
    };
    let mut cur = root.to_path_buf();
    for comp in rel.components() {
        cur.push(comp);
        match fs::symlink_metadata(&cur) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err(InstallerError::SymlinkNotAllowed(cur.display().to_string()));
                }
                if !meta.file_type().is_dir() {
                    return Err(InstallerError::NotARegularFile(cur.display().to_string()));
                }
            }
            Err(e) if e.kind() == ErrorKind::NotFound => break,
            Err(e) => return Err(InstallerError::Io(e)),
        }
    }
    Ok(())
}

/// Checks `path` using `symlink_metadata` so both live and dangling symlinks are refused.
/// Returns `Ok(true)` if `path` is an existing regular file, `Ok(false)` if it does not exist.
fn check_target_not_symlink(path: &Path) -> Result<bool, InstallerError> {
    match fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(InstallerError::SymlinkNotAllowed(path.display().to_string()));
            }
            if !meta.file_type().is_file() {
                return Err(InstallerError::NotARegularFile(path.display().to_string()));
            }
            Ok(true)
        }
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(InstallerError::Io(e)),
    }
}

/// Verifies an existing target file is writable before creating backups or replacing it via
/// atomic rename (since POSIX `rename` can otherwise overwrite a `0444` file in a writable dir).
fn ensure_target_writable_if_exists(path: &Path) -> Result<(), InstallerError> {
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(InstallerError::Io(e)),
    };
    if meta.permissions().readonly() {
        return Err(InstallerError::ReadOnlyTarget(path.display().to_string()));
    }
    if let Err(e) = OpenOptions::new().write(true).open(path) {
        if e.kind() == ErrorKind::PermissionDenied {
            return Err(InstallerError::ReadOnlyTarget(path.display().to_string()));
        }
        return Err(InstallerError::Io(e));
    }
    Ok(())
}

/// Installs/merges SigCurve configuration for a single agent target at its standard OS config path.
pub fn install_target(
    target: AgentTarget,
    dry_run: bool,
) -> Result<InstallReport, InstallerError> {
    install_target_inner(target, None, dry_run, &McpLaunchSpec::default())
}

/// Installs/merges SigCurve configuration for one or more explicit agent targets at their standard
/// OS config paths. Rejects empty `targets` instead of silently installing all targets.
pub fn install_targets(
    targets: &[AgentTarget],
    dry_run: bool,
) -> Result<Vec<InstallReport>, InstallerError> {
    install_targets_with_resource_dir(targets, dry_run, None)
}

/// Installs/merges SigCurve configuration using bundled Desktop resources (`resources/mcp/index.mjs`
/// & `resources/cli/index.mjs`) when present, falling back to PATH `sigcurve-mcp`/`sigcurve`.
pub fn install_targets_with_resource_dir(
    targets: &[AgentTarget],
    dry_run: bool,
    resource_dir: Option<&Path>,
) -> Result<Vec<InstallReport>, InstallerError> {
    let spec = resolve_launch_spec(resource_dir);
    install_targets_inner(targets, None, dry_run, &spec)
}

/// Detects installation status across all 11 supported AI agent targets.
pub fn detect_targets() -> Result<Vec<AgentTargetStatus>, InstallerError> {
    detect_targets_inner(None)
}

#[cfg(test)]
pub(crate) fn install_target_in_dir(
    target: AgentTarget,
    base_dir: &Path,
    dry_run: bool,
) -> Result<InstallReport, InstallerError> {
    install_target_inner(target, Some(base_dir), dry_run, &McpLaunchSpec::default())
}

#[cfg(test)]
pub(crate) fn install_targets_in_dir(
    targets: &[AgentTarget],
    base_dir: &Path,
    dry_run: bool,
) -> Result<Vec<InstallReport>, InstallerError> {
    install_targets_inner(targets, Some(base_dir), dry_run, &McpLaunchSpec::default())
}

#[cfg(test)]
pub(crate) fn install_targets_in_dir_with_resource_dir(
    targets: &[AgentTarget],
    base_dir: &Path,
    dry_run: bool,
    resource_dir: Option<&Path>,
) -> Result<Vec<InstallReport>, InstallerError> {
    let spec = resolve_launch_spec(resource_dir);
    install_targets_inner(targets, Some(base_dir), dry_run, &spec)
}

#[cfg(test)]
pub(crate) fn detect_targets_in_dir(
    base_dir: &Path,
) -> Result<Vec<AgentTargetStatus>, InstallerError> {
    detect_targets_inner(Some(base_dir))
}

fn detect_targets_inner(
    base_dir: Option<&Path>,
) -> Result<Vec<AgentTargetStatus>, InstallerError> {
    let mut statuses = Vec::with_capacity(11);
    for target in AgentTarget::all() {
        let (_, path) = target.resolve_root_and_path(base_dir)?;
        let exists = matches!(fs::symlink_metadata(&path), Ok(m) if m.file_type().is_file());
        let configured = if exists {
            fs::read_to_string(&path)
                .map(|raw| content_has_sigcurve(target, &raw))
                .unwrap_or(false)
        } else {
            false
        };
        statuses.push(AgentTargetStatus {
            target,
            format: target.format(),
            config_path: path.display().to_string(),
            exists,
            configured,
        });
    }
    Ok(statuses)
}

fn content_has_sigcurve(target: AgentTarget, raw: &str) -> bool {
    match target {
        AgentTarget::Vscode => serde_json::from_str::<Value>(raw)
            .ok()
            .and_then(|v| v.get("servers")?.as_object().cloned())
            .map(|m| m.contains_key("sigcurve"))
            .unwrap_or(false),
        AgentTarget::Continue => serde_json::from_str::<Value>(raw)
            .ok()
            .and_then(|v| match v.get("mcpServers") {
                Some(Value::Array(arr)) => Some(arr.iter().any(|item| {
                    item.get("name")
                        .and_then(|n| n.as_str())
                        .map(|s| s.eq_ignore_ascii_case("sigcurve"))
                        .unwrap_or(false)
                })),
                Some(Value::Object(map)) => Some(map.contains_key("sigcurve")),
                _ => Some(false),
            })
            .unwrap_or(false),
        AgentTarget::Codex => raw
            .parse::<DocumentMut>()
            .ok()
            .and_then(|doc| {
                doc.get("mcp_servers")?
                    .as_table()
                    .map(|t| t.contains_key("sigcurve"))
            })
            .unwrap_or(false),
        AgentTarget::Chatgpt => raw.contains(MD_START_MARKER) && raw.contains(SIGCURVE_MCP_URL),
        _ => serde_json::from_str::<Value>(raw)
            .ok()
            .and_then(|v| v.get("mcpServers")?.as_object().cloned())
            .map(|m| m.contains_key("sigcurve"))
            .unwrap_or(false),
    }
}

fn install_target_inner(
    target: AgentTarget,
    base_dir: Option<&Path>,
    dry_run: bool,
    spec: &McpLaunchSpec,
) -> Result<InstallReport, InstallerError> {
    let (root_dir, path) = target.resolve_root_and_path(base_dir)?;
    let path_label = path.display().to_string();

    ensure_no_symlink_subdirs(&root_dir, &path)?;
    let existed = check_target_not_symlink(&path)?;
    let existing_content = if existed {
        Some(fs::read_to_string(&path)?)
    } else {
        None
    };

    let format = target.format();
    let merged = match (target, format) {
        (AgentTarget::Vscode, _) => {
            merge_vscode_mcp_config_with_spec(existing_content.as_deref(), &path_label, spec)?
        }
        (AgentTarget::Cline, _) => {
            merge_cline_mcp_config_with_spec(existing_content.as_deref(), &path_label, spec)?
        }
        (AgentTarget::Continue, _) => {
            merge_continue_mcp_config_with_spec(existing_content.as_deref(), &path_label, spec)?
        }
        (_, ConfigFormat::Json) => {
            merge_json_mcp_config_with_spec(existing_content.as_deref(), &path_label, spec)?
        }
        (_, ConfigFormat::Toml) => {
            merge_toml_codex_config_with_spec(existing_content.as_deref(), &path_label, spec)?
        }
        (_, ConfigFormat::Markdown) => {
            merge_markdown_config_with_spec(existing_content.as_deref(), spec)
        }
    };

    let mut backup_path_out: Option<String> = None;

    if !dry_run {
        ensure_no_symlink_subdirs(&root_dir, &path)?;
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }

        if existed {
            ensure_target_writable_if_exists(&path)?;
            let backup_path = create_timestamped_backup(&path)?;
            backup_path_out = Some(backup_path.display().to_string());
        }

        write_atomic(&path, merged.as_bytes())?;
    }

    Ok(InstallReport {
        target,
        format,
        config_path: path_label,
        backup_path: backup_path_out,
        created: !existed,
        dry_run,
    })
}

fn install_targets_inner(
    targets: &[AgentTarget],
    base_dir: Option<&Path>,
    dry_run: bool,
    spec: &McpLaunchSpec,
) -> Result<Vec<InstallReport>, InstallerError> {
    if targets.is_empty() {
        return Err(InstallerError::EmptyTargets);
    }

    let mut reports = Vec::with_capacity(targets.len());
    for &target in targets {
        reports.push(install_target_inner(target, base_dir, dry_run, spec)?);
    }
    Ok(reports)
}

fn open_new_private_file(path: &Path) -> Result<File, std::io::Error> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let file = opts.open(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(file)
}

fn create_timestamped_backup(original: &Path) -> Result<PathBuf, InstallerError> {
    // Refuse symlinks (including dangling symlinks) on the original file.
    if !check_target_not_symlink(original)? {
        return Err(InstallerError::Io(std::io::Error::new(
            ErrorKind::NotFound,
            format!("original file not found: {}", original.display()),
        )));
    }

    let stamp = utc_compact_timestamp();
    let file_name = original
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("config");
    let parent = original.parent().unwrap_or_else(|| Path::new("."));

    // Read original bytes once before creating the backup file.
    let mut orig_bytes = Vec::new();
    File::open(original)?.read_to_end(&mut orig_bytes)?;

    let mut attempt = 0u32;
    let (backup_path, mut backup_file) = loop {
        let candidate_name = if attempt == 0 {
            format!("{file_name}.{stamp}.bak")
        } else {
            format!("{file_name}.{stamp}.{attempt}.bak")
        };
        let candidate = parent.join(candidate_name);

        // Use symlink_metadata (never .exists()) so dangling symlinks are detected and skipped.
        match fs::symlink_metadata(&candidate) {
            Ok(_) => {
                attempt = attempt.checked_add(1).ok_or_else(|| {
                    InstallerError::Io(std::io::Error::other("backup attempt overflow"))
                })?;
                continue;
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(InstallerError::Io(e)),
        }

        // create_new(true) uses O_CREAT | O_EXCL with 0600 mode on Unix, atomically refusing symlinks.
        match open_new_private_file(&candidate) {
            Ok(f) => break (candidate, f),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                attempt = attempt.checked_add(1).ok_or_else(|| {
                    InstallerError::Io(std::io::Error::other("backup attempt overflow"))
                })?;
                continue;
            }
            Err(e) => return Err(InstallerError::Io(e)),
        }
    };

    let res = (|| -> Result<(), std::io::Error> {
        backup_file.write_all(&orig_bytes)?;
        backup_file.flush()?;
        backup_file.sync_all()?;
        Ok(())
    })();
    drop(backup_file);

    if let Err(err) = res {
        let _ = fs::remove_file(&backup_path);
        return Err(InstallerError::Io(err));
    }

    Ok(backup_path)
}

fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), InstallerError> {
    // Refuse writing if target is a symlink (including dangling symlink) or non-regular file.
    if check_target_not_symlink(target)? {
        ensure_target_writable_if_exists(target)?;
    }

    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("config");
    let pid = std::process::id();

    let (tmp_path, mut tmp_file) = loop {
        let seq = INSTALL_SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(".{file_name}.{pid}.{seq}.tmp"));
        match fs::symlink_metadata(&candidate) {
            Ok(_) => continue,
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(InstallerError::Io(e)),
        }
        match open_new_private_file(&candidate) {
            Ok(f) => break (candidate, f),
            Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(InstallerError::Io(e)),
        }
    };

    let res = (|| -> Result<(), std::io::Error> {
        tmp_file.write_all(bytes)?;
        tmp_file.flush()?;
        tmp_file.sync_all()?;
        Ok(())
    })();
    drop(tmp_file);

    if let Err(err) = res {
        let _ = fs::remove_file(&tmp_path);
        return Err(InstallerError::Io(err));
    }

    // Re-check target is not a symlink right before rename.
    if let Err(err) = check_target_not_symlink(target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(InstallerError::Io(err));
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(target, fs::Permissions::from_mode(0o600));
    }

    Ok(())
}

fn utc_compact_timestamp() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;

    // Howard Hinnant's civil-from-days algorithm (UTC).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };

    format!("{year:04}{m:02}{d:02}T{hour:02}{min:02}{sec:02}Z")
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn json_merge_preserves_existing_keys_and_creates_timestamped_bak() {
        let dir = tempdir().unwrap();
        let target_path = AgentTarget::ClaudeDesktop.resolve_path_in_dir(dir.path());
        fs::create_dir_all(target_path.parent().unwrap()).unwrap();

        let original = r#"{
  "theme": "light",
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/data"]
    }
  }
}
"#;
        fs::write(&target_path, original).unwrap();

        let report = install_target_in_dir(AgentTarget::ClaudeDesktop, dir.path(), false).unwrap();
        assert!(!report.created);
        let bak_path = PathBuf::from(report.backup_path.expect("backup must be created"));
        assert!(bak_path.exists());
        assert!(bak_path.to_string_lossy().ends_with(".bak"));
        assert_eq!(fs::read_to_string(&bak_path).unwrap(), original);

        let merged: Value =
            serde_json::from_str(&fs::read_to_string(&target_path).unwrap()).unwrap();
        assert_eq!(merged["theme"], "light");
        assert_eq!(merged["mcpServers"]["filesystem"]["command"], "npx");
        assert_eq!(merged["mcpServers"]["sigcurve"]["command"], "sigcurve-mcp");
        assert_eq!(merged["mcpServers"]["sigcurve"]["args"], json!([]));
        assert_eq!(
            merged["mcpServers"]["sigcurve"]["env"]["SIGCURVE_WS_PORT"],
            "47841"
        );
        assert_eq!(
            merged["mcpServers"]["sigcurve"]["env"]["SIGCURVE_WS_URL"],
            "ws://127.0.0.1:47841"
        );
        assert_eq!(
            merged["mcpServers"]["sigcurve"]["env"]["SIGCURVE_MCP_URL"],
            "http://127.0.0.1:47842/mcp"
        );
    }

    #[test]
    fn cline_and_continue_merges_preserve_existing_entries_and_are_idempotent() {
        let dir = tempdir().unwrap();

        // Cline merge
        let cline_path = AgentTarget::Cline.resolve_path_in_dir(dir.path());
        fs::create_dir_all(cline_path.parent().unwrap()).unwrap();
        fs::write(
            &cline_path,
            r#"{"mcpServers":{"other":{"command":"other-mcp"}}}"#,
        )
        .unwrap();
        let cline_rep = install_target_in_dir(AgentTarget::Cline, dir.path(), false).unwrap();
        assert!(cline_rep.backup_path.is_some());
        let cline_val: Value =
            serde_json::from_str(&fs::read_to_string(&cline_path).unwrap()).unwrap();
        assert_eq!(cline_val["mcpServers"]["other"]["command"], "other-mcp");
        assert_eq!(cline_val["mcpServers"]["sigcurve"]["command"], "sigcurve-mcp");
        assert_eq!(cline_val["mcpServers"]["sigcurve"]["disabled"], false);
        assert_eq!(
            cline_val["mcpServers"]["sigcurve"]["env"]["SIGCURVE_WS_PORT"],
            "47841"
        );

        // Continue merge (array format + idempotent re-run)
        let cont_path = AgentTarget::Continue.resolve_path_in_dir(dir.path());
        fs::create_dir_all(cont_path.parent().unwrap()).unwrap();
        fs::write(
            &cont_path,
            r#"{"models":[{"title":"Local"}],"mcpServers":[{"name":"other","command":"other"}]}"#,
        )
        .unwrap();
        let cont_rep1 = install_target_in_dir(AgentTarget::Continue, dir.path(), false).unwrap();
        assert!(cont_rep1.backup_path.is_some());
        let cont_rep2 = install_target_in_dir(AgentTarget::Continue, dir.path(), false).unwrap();
        assert!(cont_rep2.backup_path.is_some());

        let cont_val: Value =
            serde_json::from_str(&fs::read_to_string(&cont_path).unwrap()).unwrap();
        assert_eq!(cont_val["models"][0]["title"], "Local");
        let servers = cont_val["mcpServers"].as_array().unwrap();
        assert_eq!(servers.len(), 2, "re-running Continue install must not duplicate sigcurve");
        assert_eq!(servers[0]["name"], "other");
        assert_eq!(servers[1]["name"], "sigcurve");
        assert_eq!(servers[1]["command"], "sigcurve-mcp");
        assert_eq!(servers[1]["env"]["SIGCURVE_WS_URL"], "ws://127.0.0.1:47841");
    }

    #[test]
    fn toml_merge_preserves_comments_and_existing_servers_with_bak() {
        let dir = tempdir().unwrap();
        let target_path = AgentTarget::Codex.resolve_path_in_dir(dir.path());
        fs::create_dir_all(target_path.parent().unwrap()).unwrap();

        let original = r#"# User Codex configuration
model = "gpt-5"

[mcp_servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]
"#;
        fs::write(&target_path, original).unwrap();

        let report = install_target_in_dir(AgentTarget::Codex, dir.path(), false).unwrap();
        let bak = PathBuf::from(report.backup_path.expect("TOML backup must be created"));
        assert!(bak.exists());
        assert_eq!(fs::read_to_string(&bak).unwrap(), original);

        let updated = fs::read_to_string(&target_path).unwrap();
        assert!(updated.contains("# User Codex configuration"));
        assert!(updated.contains("model = \"gpt-5\""));
        assert!(updated.contains("[mcp_servers.github]"));
        assert!(updated.contains("[mcp_servers.sigcurve]"));
        assert!(updated.contains("command = \"sigcurve-mcp\""));
        assert!(updated.contains("SIGCURVE_WS_PORT = \"47841\""));
        assert!(updated.contains("SIGCURVE_WS_URL = \"ws://127.0.0.1:47841\""));
        assert!(updated.contains("SIGCURVE_MCP_URL = \"http://127.0.0.1:47842/mcp\""));
    }

    #[test]
    fn toml_merge_returns_error_when_mcp_servers_is_not_a_table() {
        for bad_toml in [
            "mcp_servers = \"not-a-table\"\n",
            "mcp_servers = 42\n",
            "mcp_servers = []\n",
            "mcp_servers = true\n",
        ] {
            let err = merge_toml_codex_config(Some(bad_toml), "config.toml").unwrap_err();
            assert!(
                matches!(err, InstallerError::TomlNotTable(_)),
                "expected TomlNotTable for {bad_toml:?}, got {err:?}"
            );
        }
    }

    #[test]
    fn markdown_merge_is_idempotent_and_preserves_user_notes_with_bak() {
        let dir = tempdir().unwrap();
        let target_path = AgentTarget::Chatgpt.resolve_path_in_dir(dir.path());
        fs::create_dir_all(target_path.parent().unwrap()).unwrap();

        let original = "# My Lab Assay Notes\n\nDilute stock compounds in DMSO.\n";
        fs::write(&target_path, original).unwrap();

        let r1 = install_target_in_dir(AgentTarget::Chatgpt, dir.path(), false).unwrap();
        assert!(r1.backup_path.is_some());
        let first_pass = fs::read_to_string(&target_path).unwrap();
        assert!(first_pass.contains("# My Lab Assay Notes"));
        assert!(first_pass.contains("Dilute stock compounds in DMSO."));
        assert!(first_pass.contains("http://127.0.0.1:47842/mcp"));
        assert!(first_pass.contains("ws://127.0.0.1:47841"));

        // Second run must replace in-place without duplicating the SigCurve block.
        let r2 = install_target_in_dir(AgentTarget::Chatgpt, dir.path(), false).unwrap();
        assert!(r2.backup_path.is_some());
        let second_pass = fs::read_to_string(&target_path).unwrap();
        assert_eq!(second_pass.matches(MD_START_MARKER).count(), 1);
        assert_eq!(second_pass.matches(MD_END_MARKER).count(), 1);
        assert!(second_pass.contains("Dilute stock compounds in DMSO."));
    }

    #[test]
    fn rejects_empty_targets_and_installs_all_11_clients_with_dry_run_and_detection() {
        let dir = tempdir().unwrap();
        let err = install_targets_in_dir(&[], dir.path(), false).unwrap_err();
        assert!(matches!(err, InstallerError::EmptyTargets));
        let err_dry = install_targets_in_dir(&[], dir.path(), true).unwrap_err();
        assert!(matches!(err_dry, InstallerError::EmptyTargets));

        let all = AgentTarget::all();
        assert_eq!(all.len(), 11, "must support all 11 AI agent clients");

        let dry_reports = install_targets_in_dir(&all, dir.path(), true).unwrap();
        assert_eq!(dry_reports.len(), 11);
        for rep in &dry_reports {
            assert!(rep.dry_run);
            assert!(!Path::new(&rep.config_path).exists());
        }

        let before = detect_targets_in_dir(dir.path()).unwrap();
        assert!(before.iter().all(|s| !s.exists && !s.configured));

        let live_reports = install_targets_in_dir(&all, dir.path(), false).unwrap();
        assert_eq!(live_reports.len(), 11);
        for rep in &live_reports {
            assert!(rep.created);
            assert!(rep.backup_path.is_none());
            assert!(Path::new(&rep.config_path).exists());
        }

        let after = detect_targets_in_dir(dir.path()).unwrap();
        assert_eq!(after.len(), 11);
        assert!(
            after.iter().all(|s| s.exists && s.configured),
            "all 11 clients must detect as configured after install: {after:?}"
        );

        let vscode_raw =
            fs::read_to_string(AgentTarget::Vscode.resolve_path_in_dir(dir.path())).unwrap();
        let vscode_val: Value = serde_json::from_str(&vscode_raw).unwrap();
        assert_eq!(vscode_val["servers"]["sigcurve"]["type"], "stdio");
        assert_eq!(vscode_val["servers"]["sigcurve"]["command"], "sigcurve-mcp");
        assert_eq!(
            vscode_val["servers"]["sigcurve"]["env"]["SIGCURVE_WS_PORT"],
            "47841"
        );
    }

    #[test]
    fn refuses_to_overwrite_malformed_json() {
        let dir = tempdir().unwrap();
        let target_path = AgentTarget::Antigravity.resolve_path_in_dir(dir.path());
        fs::create_dir_all(target_path.parent().unwrap()).unwrap();
        fs::write(&target_path, "{ broken json ").unwrap();

        let err = install_target_in_dir(AgentTarget::Antigravity, dir.path(), false).unwrap_err();
        assert!(matches!(err, InstallerError::InvalidJson { .. }));
        assert_eq!(fs::read_to_string(&target_path).unwrap(), "{ broken json ");
    }

    #[cfg(unix)]
    #[test]
    fn refuses_live_and_dangling_symlinks_on_target_parent_and_backup() {
        use std::os::unix::fs::symlink;

        let dir = tempdir().unwrap();
        let outside = tempdir().unwrap();

        // 1. Live symlink target must be rejected without touching the pointed-to file.
        let outside_file = outside.path().join("victim.json");
        fs::write(&outside_file, r#"{"keep": true}"#).unwrap();
        let claude_path = AgentTarget::ClaudeCode.resolve_path_in_dir(dir.path());
        fs::create_dir_all(claude_path.parent().unwrap()).unwrap();
        symlink(&outside_file, &claude_path).unwrap();

        let err = install_target_in_dir(AgentTarget::ClaudeCode, dir.path(), false).unwrap_err();
        assert!(matches!(err, InstallerError::SymlinkNotAllowed(_)));
        assert_eq!(
            fs::read_to_string(&outside_file).unwrap(),
            r#"{"keep": true}"#
        );

        // 2. Dangling symlink target must be rejected without creating outside target.
        let dangling_outside = outside.path().join("should_not_be_created.toml");
        let codex_path = AgentTarget::Codex.resolve_path_in_dir(dir.path());
        fs::create_dir_all(codex_path.parent().unwrap()).unwrap();
        symlink(&dangling_outside, &codex_path).unwrap();

        let err = install_target_in_dir(AgentTarget::Codex, dir.path(), false).unwrap_err();
        assert!(matches!(err, InstallerError::SymlinkNotAllowed(_)));
        assert!(!dangling_outside.exists());

        // 3. Symlink parent config subdir must be rejected.
        let antigravity_dir = dir.path().join("antigravity");
        symlink(outside.path(), &antigravity_dir).unwrap();
        let err = install_target_in_dir(AgentTarget::Antigravity, dir.path(), false).unwrap_err();
        assert!(matches!(err, InstallerError::SymlinkNotAllowed(_)));

        // 4. Dangling symlink at candidate backup path must NOT be followed by create_timestamped_backup.
        let bak_dir = tempdir().unwrap();
        let orig = bak_dir.path().join("config.json");
        fs::write(&orig, r#"{"original": true}"#).unwrap();
        let stamp = utc_compact_timestamp();
        let dangling_bak_target = outside.path().join("pwned.bak");
        let trap_bak = bak_dir.path().join(format!("config.json.{stamp}.bak"));
        symlink(&dangling_bak_target, &trap_bak).unwrap();

        let actual_bak = create_timestamped_backup(&orig).unwrap();
        assert_ne!(actual_bak, trap_bak);
        assert!(!dangling_bak_target.exists());
        assert_eq!(
            fs::read_to_string(&actual_bak).unwrap(),
            r#"{"original": true}"#
        );
    }

    #[test]
    fn refuses_to_overwrite_readonly_config_file_without_leaving_backup() {
        let dir = tempdir().unwrap();
        let cfg_path = AgentTarget::Cursor.resolve_path_in_dir(dir.path());
        fs::create_dir_all(cfg_path.parent().unwrap()).unwrap();
        fs::write(&cfg_path, r#"{"mcpServers":{"existing":{"command":"x"}}}"#).unwrap();

        let mut perms = fs::metadata(&cfg_path).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&cfg_path, perms).unwrap();

        let err = install_target_in_dir(AgentTarget::Cursor, dir.path(), false).unwrap_err();
        assert!(
            matches!(err, InstallerError::ReadOnlyTarget(_)),
            "expected ReadOnlyTarget, got {err:?}"
        );
        // Original content intact and zero .bak / .tmp files left behind.
        assert_eq!(
            fs::read_to_string(&cfg_path).unwrap(),
            r#"{"mcpServers":{"existing":{"command":"x"}}}"#
        );
        let siblings: Vec<_> = fs::read_dir(cfg_path.parent().unwrap())
            .unwrap()
            .filter_map(|e| e.ok())
            .collect();
        assert_eq!(siblings.len(), 1, "expected only original config file");

        // Restore write permission for clean tempdir drop on all platforms.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&cfg_path, fs::Permissions::from_mode(0o644));
        }
        #[cfg(not(unix))]
        {
            let mut p = fs::metadata(&cfg_path).unwrap().permissions();
            p.set_readonly(false);
            let _ = fs::set_permissions(&cfg_path, p);
        }
    }

    #[test]
    fn resolves_bundled_mcp_and_cli_resources_and_enforces_0600_permissions() {
        let dir = tempdir().unwrap();
        let res_dir = tempdir().unwrap();
        let mcp_file = res_dir.path().join("resources").join("mcp").join("index.mjs");
        let cli_file = res_dir.path().join("resources").join("cli").join("index.mjs");
        fs::create_dir_all(mcp_file.parent().unwrap()).unwrap();
        fs::create_dir_all(cli_file.parent().unwrap()).unwrap();
        fs::write(&mcp_file, "// bundled mcp\n").unwrap();
        fs::write(&cli_file, "// bundled cli\n").unwrap();

        let canon_mcp = fs::canonicalize(&mcp_file).unwrap();
        let canon_cli = fs::canonicalize(&cli_file).unwrap();

        // Pre-create ClaudeDesktop config so backup is also exercised
        let claude_path = AgentTarget::ClaudeDesktop.resolve_path_in_dir(dir.path());
        fs::create_dir_all(claude_path.parent().unwrap()).unwrap();
        fs::write(&claude_path, r#"{"mcpServers":{}}"#).unwrap();

        let reports = install_targets_in_dir_with_resource_dir(
            &[
                AgentTarget::ClaudeDesktop,
                AgentTarget::Vscode,
                AgentTarget::Codex,
                AgentTarget::Chatgpt,
            ],
            dir.path(),
            false,
            Some(res_dir.path()),
        )
        .unwrap();
        assert_eq!(reports.len(), 4);

        let claude_json: Value =
            serde_json::from_str(&fs::read_to_string(&claude_path).unwrap()).unwrap();
        assert_eq!(claude_json["mcpServers"]["sigcurve"]["command"], "node");
        assert_eq!(
            claude_json["mcpServers"]["sigcurve"]["args"],
            json!([canon_mcp.display().to_string()])
        );

        let codex_path = AgentTarget::Codex.resolve_path_in_dir(dir.path());
        let codex_raw = fs::read_to_string(&codex_path).unwrap();
        assert!(codex_raw.contains("command = \"node\""));
        assert!(codex_raw.contains(&canon_mcp.display().to_string()));

        let chatgpt_path = AgentTarget::Chatgpt.resolve_path_in_dir(dir.path());
        let chatgpt_raw = fs::read_to_string(&chatgpt_path).unwrap();
        assert!(!chatgpt_raw.contains("npx sigcurve"));
        assert!(chatgpt_raw.contains(&canon_cli.display().to_string()));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let cfg_mode = fs::metadata(&claude_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(cfg_mode, 0o600, "written config must be 0600 on Unix");
            let bak_path = PathBuf::from(reports[0].backup_path.as_ref().unwrap());
            let bak_mode = fs::metadata(&bak_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(bak_mode, 0o600, "backup config must be 0600 on Unix");
        }
    }
}
