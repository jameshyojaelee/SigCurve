pub mod agent_installer;
pub mod integrations;
pub mod vault;
pub mod ws_bridge;

use agent_installer::{
    detect_targets, install_targets_with_resource_dir, AgentTarget, AgentTargetStatus,
    InstallReport,
};
use base64::Engine as _;
use integrations::{
    execute_llm_request, execute_notion_request, IntegrationState, LlmApiRequest, LlmApiResponse,
    NotionApiRequest, NotionApiResponse,
};
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use vault::{VaultFileEntry, WorkspaceVault};
use ws_bridge::{
    allowed_origin_patterns, default_desktop_runtime_path, generate_handoff_token,
    HandoffFocusCallback, WsBridgeConfig, WsBridgeHandle, WsBridgeStatus, DEFAULT_WS_HOST,
    DEFAULT_WS_PORT, MAX_WS_CLIENTS,
};

pub const MAX_OPENED_FILE_BYTES: u64 = 256 * 1024 * 1024;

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

fn default_vault_root() -> PathBuf {
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        PathBuf::from(home).join(".sigcurve").join("vault")
    } else {
        std::env::temp_dir().join("sigcurve-vault")
    }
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

/// Checks whether a normalized path string refers to filesystem root, `$HOME`, broad shared roots
/// (`/Users`, `/tmp`, `/var`), sensitive dotfiles (`~/.ssh`, `~/.gnupg`, `~/.aws`, `~/.config`),
/// or a protected OS directory.
fn is_forbidden_vault_root_str(raw: &str) -> bool {
    let lower = match normalize_policy_path(raw) {
        Some(s) => s,
        // Empty, NUL, or bare Unix root "/"
        None => return true,
    };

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
    if FORBIDDEN_EXACT_ROOTS.contains(&lower.as_str()) {
        return true;
    }

    const FORBIDDEN_SENSITIVE_SUBDIRS: &[&str] = &[
        ".ssh", ".gnupg", ".aws", ".config", ".kube", ".docker", ".claude", ".cursor", ".codex",
        ".gemini", "library", "appdata",
    ];
    for sub in FORBIDDEN_SENSITIVE_SUBDIRS {
        let tilde_prefix = format!("~/{sub}");
        if lower == tilde_prefix || lower.starts_with(&format!("{tilde_prefix}/")) {
            return true;
        }
    }

    for home in candidate_home_roots_lower() {
        if lower == home {
            return true;
        }
        for sub in FORBIDDEN_SENSITIVE_SUBDIRS {
            let sensitive = format!("{home}/{sub}");
            if lower == sensitive || lower.starts_with(&format!("{sensitive}/")) {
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
        if lower == *prefix || lower.starts_with(&format!("{prefix}/")) {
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
            if drive_rel == *prefix || drive_rel.starts_with(&format!("{prefix}/")) {
                return true;
            }
        }
    }

    false
}

/// Validates that a candidate vault root is an existing canonical directory and is NOT `/` or a
/// protected OS/system directory.
pub fn validate_vault_root(path: impl AsRef<Path>) -> Result<PathBuf, String> {
    let raw = path.as_ref();
    let raw_str = raw.to_string_lossy();
    if is_forbidden_vault_root_str(&raw_str) {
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

    if canon.parent().is_none() || is_forbidden_vault_root_str(&canon.to_string_lossy()) {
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
    opened_files: Mutex<Vec<PathBuf>>,
    last_export_dir: Mutex<Option<PathBuf>>,
}

impl Default for DesktopState {
    fn default() -> Self {
        Self {
            ws_bridge: Mutex::new(None),
            vault_root: Mutex::new(default_vault_root()),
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
            opened_files: Mutex::new(Vec::new()),
            last_export_dir: Mutex::new(None),
        })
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
        let valid = validate_vault_root(path)?;
        let mut guard = self
            .vault_root
            .lock()
            .map_err(|_| "failed to lock vault_root state".to_string())?;
        *guard = valid.clone();
        Ok(valid.display().to_string())
    }

    fn open_pinned_vault(&self, create_if_missing: bool) -> Result<WorkspaceVault, String> {
        let root = {
            let guard = self
                .vault_root
                .lock()
                .map_err(|_| "failed to lock vault_root state".to_string())?;
            guard.clone()
        };
        if is_forbidden_vault_root_str(&root.to_string_lossy()) {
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
            || is_forbidden_vault_root_str(&vault.root().to_string_lossy())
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
        if config_dir.is_some() {
            return Err("custom config_dir override is not permitted over IPC".to_string());
        }
        install_targets_with_resource_dir(&targets, dry_run.unwrap_or(false), resource_dir)
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub fn install_agent_configs(
        app_handle: tauri::AppHandle,
        window: tauri::WebviewWindow,
        targets: Vec<AgentTarget>,
        config_dir: Option<String>,
        dry_run: Option<bool>,
    ) -> Result<Vec<InstallReport>, String> {
        use tauri::Manager;
        require_main_window(&window)?;
        let resource_dir = app_handle.path().resource_dir().ok();
        install_agent_configs_ipc_with_resource_dir(
            targets,
            config_dir,
            dry_run,
            resource_dir.as_deref(),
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
            .manage(DesktopState::default())
            .manage(IntegrationState::new())
            .setup(|app| {
                let state = app.state::<DesktopState>();

                // Pin default vault root to app_data_dir/vault
                if let Ok(app_data) = app.path().app_data_dir() {
                    let vault_dir = app_data.join("vault");
                    let _ = fs::create_dir_all(&vault_dir);
                    let _ = state.set_vault_root(&vault_dir);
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
                    runtime_file_path: Some(default_desktop_runtime_path()),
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
                commands::get_strict_offline,
                commands::set_strict_offline,
                commands::notion_api_request,
                commands::llm_api_request,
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
        assert_eq!(conf["version"].as_str(), Some("0.2.0"));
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
}
