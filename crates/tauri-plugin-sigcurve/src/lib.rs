//! Decoupled mobile-safe Tauri v2 Studio Plugin for **SigCurve** (`plugin:sigcurve|*`).
//!
//! Designed for unified mounting inside `OpenScienceInfra-iOS` (`aarch64-apple-ios` &
//! `aarch64-apple-ios-sim`) with zero desktop-only dependencies (`rfd`, local CLI spawners,
//! `ws_bridge`, `agent_installer`, and OpenSSL are excluded).

pub mod integrations;
pub mod vault;

use integrations::{
    execute_eln_request, execute_llm_request, execute_notion_request, ElnApiRequest,
    ElnApiResponse, IntegrationState, LlmApiRequest, LlmApiResponse, NotionApiRequest,
    NotionApiResponse,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::plugin::{Builder as PluginBuilder, TauriPlugin};
use tauri::{Manager, Runtime};
use vault::{VaultFileEntry, WorkspaceVault};

/// Shared OSI Vault relative namespace dedicated to SigCurve.
pub const OSI_STATS_VAULT_SUBPATH: &str = "OSI-Vault/Stats";
pub const OSI_VAULT_ROOT_DIR: &str = "OSI-Vault";
pub const MAX_OPENED_FILE_BYTES: u64 = 64 * 1024 * 1024; // 64 MiB

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OpenedFileEntry {
    pub path: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PlatformInfo {
    pub os: String,
    pub arch: String,
    pub version: String,
    pub display_server: String,
}

pub struct SigCurvePluginState {
    /// Canonical `/OSI-Vault` parent boundary (for reading shared handoff / vault files).
    osi_vault_boundary: Mutex<Option<PathBuf>>,
    /// Canonical `/OSI-Vault/Stats` root boundary that `vault_*` commands cannot escape.
    stats_vault_boundary: Mutex<Option<PathBuf>>,
    /// Active pinned `WorkspaceVault` scoped inside `/OSI-Vault/Stats`.
    vault_root: Mutex<Option<PathBuf>>,
    /// Explicitly opened file allowlist (e.g. files passed via `osi:open-file`).
    opened_files: Mutex<Vec<OpenedFileEntry>>,
    opened_file_allowlist: Mutex<HashSet<PathBuf>>,
}

impl Default for SigCurvePluginState {
    fn default() -> Self {
        Self {
            osi_vault_boundary: Mutex::new(None),
            stats_vault_boundary: Mutex::new(None),
            vault_root: Mutex::new(None),
            opened_files: Mutex::new(Vec::new()),
            opened_file_allowlist: Mutex::new(HashSet::new()),
        }
    }
}

impl SigCurvePluginState {
    /// Pins SigCurve's vault inside `<base_dir>/OSI-Vault/Stats`, creating the directory
    /// tree if absent.
    pub fn initialize_osi_vault(&self, base_dir: &Path) -> Result<PathBuf, String> {
        let osi_root = base_dir.join(OSI_VAULT_ROOT_DIR);
        let stats_root = base_dir.join(OSI_STATS_VAULT_SUBPATH);
        fs::create_dir_all(&stats_root)
            .map_err(|e| format!("Failed to create {}: {e}", stats_root.display()))?;

        let canon_osi = fs::canonicalize(&osi_root)
            .map_err(|e| format!("Failed to canonicalize {}: {e}", osi_root.display()))?;
        let canon_stats = fs::canonicalize(&stats_root)
            .map_err(|e| format!("Failed to canonicalize {}: {e}", stats_root.display()))?;

        if !canon_stats.starts_with(&canon_osi) {
            return Err("Stats vault escaped OSI-Vault boundary".to_string());
        }

        if let Ok(mut guard) = self.osi_vault_boundary.lock() {
            *guard = Some(canon_osi);
        }
        if let Ok(mut guard) = self.stats_vault_boundary.lock() {
            *guard = Some(canon_stats.clone());
        }
        if let Ok(mut guard) = self.vault_root.lock() {
            *guard = Some(canon_stats.clone());
        }

        Ok(canon_stats)
    }

    fn open_vault(&self) -> Result<WorkspaceVault, String> {
        let root = {
            let guard = self
                .vault_root
                .lock()
                .map_err(|_| "failed to lock vault_root state".to_string())?;
            guard
                .clone()
                .ok_or_else(|| "SigCurve vault root has not been initialized".to_string())?
        };
        WorkspaceVault::open_or_create(&root).map_err(|e| e.to_string())
    }

    pub fn get_vault_root(&self) -> Result<String, String> {
        let vault = self.open_vault()?;
        Ok(vault.root().display().to_string())
    }

    /// Updates the active vault directory strictly within the pinned `/OSI-Vault/Stats`
    /// boundary (refusing traversal, symlinks, or paths outside `/OSI-Vault/Stats`).
    pub fn set_vault_root(&self, requested: &str) -> Result<String, String> {
        let trimmed = requested.trim();
        if trimmed.is_empty() || trimmed.contains('\0') {
            return Err("vault root path must be non-empty and contain no NUL bytes".to_string());
        }

        let boundary = {
            let guard = self
                .stats_vault_boundary
                .lock()
                .map_err(|_| "failed to lock stats_vault_boundary state".to_string())?;
            guard
                .clone()
                .ok_or_else(|| "SigCurve vault boundary has not been initialized".to_string())?
        };

        let req_path = PathBuf::from(trimmed);
        // Reject any `..` traversal components before touching disk.
        for comp in req_path.components() {
            if matches!(comp, std::path::Component::ParentDir) {
                return Err(format!(
                    "Vault root '{}' must not contain parent traversal ('..')",
                    requested
                ));
            }
        }

        // Resolve relative subpaths beneath `boundary`, or validate that an absolute path's
        // deepest existing ancestor canonicalizes inside `boundary` BEFORE creating directories.
        let rel_subpath: PathBuf = if req_path.is_absolute() {
            if let Ok(stripped) = req_path.strip_prefix(&boundary) {
                stripped.to_path_buf()
            } else {
                let mut existing_prefix = req_path.clone();
                let mut tail_segs = Vec::new();
                while fs::symlink_metadata(&existing_prefix).is_err() {
                    if let Some(name) = existing_prefix.file_name() {
                        tail_segs.push(name.to_os_string());
                    } else {
                        return Err(format!(
                            "Vault root '{}' must remain inside {}",
                            req_path.display(),
                            boundary.display()
                        ));
                    }
                    if !existing_prefix.pop() {
                        return Err(format!(
                            "Vault root '{}' must remain inside {}",
                            req_path.display(),
                            boundary.display()
                        ));
                    }
                }
                let existing_meta = fs::symlink_metadata(&existing_prefix).map_err(|e| {
                    format!(
                        "Unable to inspect ancestor '{}': {e}",
                        existing_prefix.display()
                    )
                })?;
                if existing_meta.file_type().is_symlink() {
                    return Err(format!(
                        "Refusing symlinked vault ancestor '{}'",
                        existing_prefix.display()
                    ));
                }
                let canon_existing = fs::canonicalize(&existing_prefix).map_err(|_| {
                    format!(
                        "Vault root '{}' must remain inside {}",
                        req_path.display(),
                        boundary.display()
                    )
                })?;
                if !canon_existing.starts_with(&boundary) {
                    return Err(format!(
                        "Vault root '{}' must remain inside {}",
                        req_path.display(),
                        boundary.display()
                    ));
                }
                let mut rel = canon_existing
                    .strip_prefix(&boundary)
                    .map_err(|_| {
                        format!(
                            "Vault root '{}' must remain inside {}",
                            req_path.display(),
                            boundary.display()
                        )
                    })?
                    .to_path_buf();
                for seg in tail_segs.into_iter().rev() {
                    rel.push(seg);
                }
                rel
            }
        } else {
            req_path
        };

        // Walk every component from `boundary` down to `candidate` and reject any existing
        // symlink or non-directory component BEFORE `create_dir_all` touches disk.
        let mut cur = boundary.clone();
        for comp in rel_subpath.components() {
            match comp {
                std::path::Component::CurDir => {}
                std::path::Component::Normal(seg) => {
                    cur.push(seg);
                    if let Ok(meta) = fs::symlink_metadata(&cur) {
                        if meta.file_type().is_symlink() {
                            return Err(format!(
                                "Refusing symlinked vault directory '{}'",
                                cur.display()
                            ));
                        }
                        if !meta.file_type().is_dir() {
                            return Err(format!(
                                "Refusing non-directory component '{}' along vault path",
                                cur.display()
                            ));
                        }
                    }
                }
                _ => {
                    return Err(format!(
                        "Vault root '{}' must remain inside {}",
                        requested,
                        boundary.display()
                    ));
                }
            }
        }
        let candidate = cur;

        fs::create_dir_all(&candidate)
            .map_err(|e| format!("Failed to create vault directory: {e}"))?;
        let canon = fs::canonicalize(&candidate)
            .map_err(|e| format!("Failed to canonicalize vault directory: {e}"))?;

        if !canon.starts_with(&boundary) {
            return Err(format!(
                "Vault root '{}' must remain inside {}",
                canon.display(),
                boundary.display()
            ));
        }

        let mut guard = self
            .vault_root
            .lock()
            .map_err(|_| "failed to lock vault_root state".to_string())?;
        *guard = Some(canon.clone());
        Ok(canon.display().to_string())
    }

    pub fn read_workspace(&self, relative_path: &str) -> Result<serde_json::Value, String> {
        let vault = self.open_vault()?;
        vault
            .read_workspace(relative_path)
            .map_err(|e| e.to_string())
    }

    pub fn write_workspace(
        &self,
        relative_path: &str,
        workspace: &serde_json::Value,
    ) -> Result<String, String> {
        let vault = self.open_vault()?;
        let written = vault
            .write_workspace(relative_path, workspace)
            .map_err(|e| e.to_string())?;
        Ok(written.display().to_string())
    }

    pub fn read_vault_bytes(&self, relative_path: &str) -> Result<Vec<u8>, String> {
        let vault = self.open_vault()?;
        vault.read_bytes(relative_path).map_err(|e| e.to_string())
    }

    pub fn write_vault_bytes(&self, relative_path: &str, bytes: &[u8]) -> Result<String, String> {
        if (bytes.len() as u64) > MAX_OPENED_FILE_BYTES {
            return Err(format!(
                "payload exceeds maximum allowed size of {MAX_OPENED_FILE_BYTES} bytes"
            ));
        }
        let vault = self.open_vault()?;
        let written = vault
            .write_bytes_atomic(relative_path, bytes)
            .map_err(|e| e.to_string())?;
        Ok(written.display().to_string())
    }

    pub fn list_data_files(&self) -> Result<Vec<VaultFileEntry>, String> {
        let vault = self.open_vault()?;
        vault.list_data_files().map_err(|e| e.to_string())
    }

    pub fn register_opened_file(&self, path: &Path) -> Result<OpenedFileEntry, String> {
        let raw_str = path.to_string_lossy();
        if raw_str.is_empty() || raw_str.contains('\0') {
            return Err("opened file path must be non-empty and contain no NUL bytes".to_string());
        }
        let meta = fs::symlink_metadata(path)
            .map_err(|e| format!("Unable to inspect opened file '{}': {e}", path.display()))?;
        if meta.file_type().is_symlink() {
            return Err(format!(
                "Refusing to register symlinked file '{}'",
                path.display()
            ));
        }
        let canon = fs::canonicalize(path)
            .map_err(|e| format!("Unable to canonicalize opened file '{}': {e}", path.display()))?;
        let canon_meta = fs::metadata(&canon)
            .map_err(|e| format!("Unable to read metadata for '{}': {e}", canon.display()))?;
        if !canon_meta.is_file() {
            return Err(format!(
                "Opened path is not a regular file: '{}'",
                canon.display()
            ));
        }
        if canon_meta.len() > MAX_OPENED_FILE_BYTES {
            return Err(format!(
                "Opened file exceeds maximum allowed size of {MAX_OPENED_FILE_BYTES} bytes"
            ));
        }

        let name = canon
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("file")
            .to_string();
        let entry = OpenedFileEntry {
            path: canon.display().to_string(),
            name,
        };

        if let Ok(mut allowlist) = self.opened_file_allowlist.lock() {
            allowlist.insert(canon);
        }
        if let Ok(mut list) = self.opened_files.lock() {
            if !list.iter().any(|e| e.path == entry.path) {
                list.push(entry.clone());
            }
        }
        Ok(entry)
    }

    pub fn get_opened_files(&self) -> Result<Vec<OpenedFileEntry>, String> {
        let guard = self
            .opened_files
            .lock()
            .map_err(|_| "failed to lock opened_files state".to_string())?;
        Ok(guard.clone())
    }

    /// Reads an opened file strictly from either the explicit opened-file allowlist
    /// or inside the canonical `/OSI-Vault` boundary (blocking symlinks, traversal,
    /// arbitrary filesystem paths, and files > 64 MiB).
    pub fn read_opened_file(&self, path: &str) -> Result<Vec<u8>, String> {
        let trimmed = path.trim();
        if trimmed.is_empty() || trimmed.contains('\0') {
            return Err("file path must be non-empty and contain no NUL bytes".to_string());
        }
        let req_path = PathBuf::from(trimmed);
        let meta = fs::symlink_metadata(&req_path)
            .map_err(|e| format!("Cannot access file '{trimmed}': {e}"))?;
        if meta.file_type().is_symlink() {
            return Err(format!("Refusing to read symlinked file '{trimmed}'"));
        }
        let canon = fs::canonicalize(&req_path)
            .map_err(|e| format!("Cannot resolve file '{trimmed}': {e}"))?;

        let in_allowlist = self
            .opened_file_allowlist
            .lock()
            .map(|g| g.contains(&canon))
            .unwrap_or(false);
        let in_osi_vault = self
            .osi_vault_boundary
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .map(|boundary| canon.starts_with(&boundary))
            .unwrap_or(false);

        if !in_allowlist && !in_osi_vault {
            return Err(format!(
                "Access denied: '{}' is not in the opened-file allowlist or OSI-Vault boundary",
                canon.display()
            ));
        }

        vault::read_bounded_regular_file(&canon, MAX_OPENED_FILE_BYTES)
            .map_err(|e| format!("Failed reading '{trimmed}': {e}"))
    }
}

pub fn detect_display_server() -> String {
    #[cfg(target_os = "ios")]
    {
        return "uikit".to_string();
    }
    #[cfg(target_os = "macos")]
    {
        return "cocoa".to_string();
    }
    #[cfg(target_os = "windows")]
    {
        return "win32".to_string();
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos", target_os = "windows")))]
    {
        if std::env::var_os("WAYLAND_DISPLAY").is_some() {
            return "wayland".to_string();
        }
        if std::env::var_os("DISPLAY").is_some() {
            return "x11".to_string();
        }
        "headless".to_string()
    }
}

mod commands {
    use super::*;

    #[tauri::command]
    pub fn vault_get_root(state: tauri::State<'_, SigCurvePluginState>) -> Result<String, String> {
        state.get_vault_root()
    }

    #[tauri::command]
    pub fn vault_set_root(
        state: tauri::State<'_, SigCurvePluginState>,
        path: String,
    ) -> Result<String, String> {
        state.set_vault_root(&path)
    }

    #[tauri::command]
    pub fn vault_read_workspace(
        state: tauri::State<'_, SigCurvePluginState>,
        relative_path: String,
    ) -> Result<serde_json::Value, String> {
        state.read_workspace(&relative_path)
    }

    #[tauri::command]
    pub fn vault_write_workspace(
        state: tauri::State<'_, SigCurvePluginState>,
        relative_path: String,
        workspace: serde_json::Value,
    ) -> Result<String, String> {
        state.write_workspace(&relative_path, &workspace)
    }

    #[tauri::command]
    pub fn vault_read_bytes(
        state: tauri::State<'_, SigCurvePluginState>,
        relative_path: String,
    ) -> Result<Vec<u8>, String> {
        state.read_vault_bytes(&relative_path)
    }

    #[tauri::command]
    pub fn vault_write_bytes(
        state: tauri::State<'_, SigCurvePluginState>,
        relative_path: String,
        bytes: Vec<u8>,
    ) -> Result<String, String> {
        state.write_vault_bytes(&relative_path, &bytes)
    }

    #[tauri::command]
    pub fn vault_list_files(
        state: tauri::State<'_, SigCurvePluginState>,
    ) -> Result<Vec<VaultFileEntry>, String> {
        state.list_data_files()
    }

    #[tauri::command]
    pub fn get_strict_offline(state: tauri::State<'_, IntegrationState>) -> Result<bool, String> {
        Ok(state.is_strict_offline())
    }

    #[tauri::command]
    pub fn set_strict_offline(
        state: tauri::State<'_, IntegrationState>,
        enabled: bool,
    ) -> Result<bool, String> {
        Ok(state.set_strict_offline(enabled))
    }

    #[tauri::command]
    pub async fn notion_api_request(
        state: tauri::State<'_, IntegrationState>,
        req: NotionApiRequest,
    ) -> Result<NotionApiResponse, String> {
        execute_notion_request(&state, req).await
    }

    #[tauri::command]
    pub async fn eln_api_request(
        state: tauri::State<'_, IntegrationState>,
        req: ElnApiRequest,
    ) -> Result<ElnApiResponse, String> {
        execute_eln_request(&state, req).await
    }

    #[tauri::command]
    pub async fn llm_api_request(
        state: tauri::State<'_, IntegrationState>,
        req: LlmApiRequest,
    ) -> Result<LlmApiResponse, String> {
        execute_llm_request(&state, req).await
    }

    #[tauri::command]
    pub fn get_opened_files(
        state: tauri::State<'_, SigCurvePluginState>,
    ) -> Result<Vec<OpenedFileEntry>, String> {
        state.get_opened_files()
    }

    #[tauri::command]
    pub fn read_opened_file(
        state: tauri::State<'_, SigCurvePluginState>,
        path: String,
    ) -> Result<Vec<u8>, String> {
        state.read_opened_file(&path)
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
}

pub use commands::get_platform_info;

/// Initializes the decoupled SigCurve Tauri v2 plugin (`plugin:sigcurve|*`).
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    PluginBuilder::new("sigcurve")
        .invoke_handler(tauri::generate_handler![
            commands::vault_get_root,
            commands::vault_set_root,
            commands::vault_read_workspace,
            commands::vault_write_workspace,
            commands::vault_read_bytes,
            commands::vault_write_bytes,
            commands::vault_list_files,
            commands::get_strict_offline,
            commands::set_strict_offline,
            commands::notion_api_request,
            commands::eln_api_request,
            commands::llm_api_request,
            commands::get_opened_files,
            commands::read_opened_file,
            commands::get_platform_info,
        ])
        .setup(|app, _api| {
            let plugin_state = SigCurvePluginState::default();
            let base_dir = app
                .path()
                .document_dir()
                .or_else(|_| app.path().app_data_dir())
                .unwrap_or_else(|_| std::env::temp_dir());
            let _ = plugin_state.initialize_osi_vault(&base_dir);
            app.manage(plugin_state);
            app.manage(IntegrationState::new());
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;
    use integrations::{validate_llm_url, validate_notion_url, LlmProvider};
    use tempfile::tempdir;

    #[test]
    fn vault_initializes_under_osi_vault_stats_and_roundtrips_workspace() {
        let dir = tempdir().unwrap();
        let state = SigCurvePluginState::default();
        let root = state.initialize_osi_vault(dir.path()).unwrap();
        assert!(root.ends_with("OSI-Vault/Stats"));
        assert_eq!(state.get_vault_root().unwrap(), root.display().to_string());

        let ws = serde_json::json!({
            "schemaVersion": "1.0.0",
            "name": "iOS 4PL Dose-Response"
        });
        state
            .write_workspace("studies/ic50.sigcurve.json", &ws)
            .unwrap();
        let loaded = state.read_workspace("studies/ic50.sigcurve.json").unwrap();
        assert_eq!(loaded, ws);

        state
            .write_vault_bytes("imports/flowcyto.pzfx", b"<GraphPadPrismFile/>")
            .unwrap();
        let raw = state.read_vault_bytes("imports/flowcyto.pzfx").unwrap();
        assert_eq!(raw, b"<GraphPadPrismFile/>");

        let files = state.list_data_files().unwrap();
        let rels: Vec<&str> = files.iter().map(|f| f.relative_path.as_str()).collect();
        assert_eq!(rels, vec!["imports/flowcyto.pzfx", "studies/ic50.sigcurve.json"]);
    }

    #[test]
    fn vault_blocks_escape_outside_osi_vault_stats() {
        let dir = tempdir().unwrap();
        let outside = tempdir().unwrap();
        let state = SigCurvePluginState::default();
        state.initialize_osi_vault(dir.path()).unwrap();

        assert!(state.set_vault_root("../Other").is_err());
        assert!(state
            .set_vault_root(&outside.path().display().to_string())
            .is_err());
        assert!(state.read_vault_bytes("../secret.csv").is_err());
        assert!(state.read_workspace("config.json").is_err());

        // Subdirectory strictly inside /OSI-Vault/Stats is allowed.
        let nested = state.set_vault_root("cohort-a").unwrap();
        assert!(nested.ends_with("OSI-Vault/Stats/cohort-a"));
    }

    #[test]
    fn opened_files_allowlist_and_osi_vault_boundary_enforced() {
        let dir = tempdir().unwrap();
        let outside = tempdir().unwrap();
        let state = SigCurvePluginState::default();
        state.initialize_osi_vault(dir.path()).unwrap();

        // File outside allowlist and outside OSI-Vault is blocked.
        let secret = outside.path().join("secret.csv");
        fs::write(&secret, b"top,secret\n1,2\n").unwrap();
        assert!(state.read_opened_file(&secret.display().to_string()).is_err());

        // Once explicitly registered as an opened file, reading succeeds.
        let entry = state.register_opened_file(&secret).unwrap();
        assert_eq!(entry.name, "secret.csv");
        assert_eq!(state.get_opened_files().unwrap().len(), 1);
        assert_eq!(
            state.read_opened_file(&entry.path).unwrap(),
            b"top,secret\n1,2\n"
        );

        // Shared handoff file inside /OSI-Vault/Handoff is readable without separate registration.
        let handoff_dir = dir.path().join("OSI-Vault/Handoff/ho-1");
        fs::create_dir_all(&handoff_dir).unwrap();
        let handoff_csv = handoff_dir.join("pixelogy.csv");
        fs::write(&handoff_csv, b"group,intensity\nCtrl,12.4\n").unwrap();
        assert_eq!(
            state
                .read_opened_file(&handoff_csv.display().to_string())
                .unwrap(),
            b"group,intensity\nCtrl,12.4\n"
        );
    }

    #[tokio::test]
    async fn strict_offline_defaults_true_and_blocks_cloud_notion_and_llm() {
        let state = IntegrationState::new();
        assert!(state.is_strict_offline());

        let notion_err = execute_notion_request(
            &state,
            NotionApiRequest {
                url: "https://api.notion.com/v1/users/me".to_string(),
                method: "GET".to_string(),
                headers: None,
                body: None,
                body_base64: None,
            },
        )
        .await
        .unwrap_err();
        assert!(notion_err.contains("Strict Offline Mode"));

        let llm_err = execute_llm_request(
            &state,
            LlmApiRequest {
                provider: Some(LlmProvider::Anthropic),
                url: "https://api.anthropic.com/v1/messages".to_string(),
                method: "POST".to_string(),
                headers: None,
                body: Some("{}".to_string()),
                body_base64: None,
            },
        )
        .await
        .unwrap_err();
        assert!(llm_err.contains("Strict Offline Mode"));

        assert!(!state.set_strict_offline(false));
        assert!(!state.is_strict_offline());
        assert!(validate_notion_url("https://api.notion.com/v1/pages").is_ok());
        assert!(validate_notion_url("https://evil.example.com/v1/pages").is_err());
        assert!(validate_llm_url(None, "https://api.openai.com/v1/responses").is_ok());
        assert!(validate_llm_url(None, "http://169.254.169.254/latest/meta-data").is_err());
    }

    #[test]
    fn platform_info_and_plugin_builder_compile_cleanly() {
        let info = get_platform_info();
        assert_eq!(info.version, env!("CARGO_PKG_VERSION"));
        assert!(!info.os.is_empty());
        assert!(!info.arch.is_empty());
        assert!(!info.display_server.is_empty());

        let _plugin: TauriPlugin<tauri::test::MockRuntime> = init();
    }

    #[test]
    fn loop9_set_vault_root_rejects_external_and_symlink_paths_before_mkdir_and_redacts_secrets() {
        let base = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let state = SigCurvePluginState::default();
        let stats_root = state.initialize_osi_vault(base.path()).unwrap();

        // External non-existent directory MUST NOT be created on disk when rejected
        let outside_new = outside.path().join("must-not-be-created").join("sub");
        assert!(state
            .set_vault_root(&outside_new.display().to_string())
            .is_err());
        assert!(
            !outside.path().join("must-not-be-created").exists(),
            "set_vault_root must reject out-of-boundary paths BEFORE create_dir_all"
        );

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let sym_sub = stats_root.join("sym-escape");
            symlink(outside.path(), &sym_sub).unwrap();
            let through_sym = sym_sub.join("nested-created");
            assert!(state
                .set_vault_root(&through_sym.display().to_string())
                .is_err());
            assert!(!outside.path().join("nested-created").exists());
        }

        let scrubbed = integrations::redact_secrets(
            "Authorization: Bearer ntn_1234567890abcdef and sk-ant-secret123456789 ?key=AIzaSyA1234567890abcdef",
        );
        assert!(!scrubbed.contains("ntn_1234567890abcdef"));
        assert!(!scrubbed.contains("sk-ant-secret123456789"));
        assert!(!scrubbed.contains("AIzaSyA1234567890abcdef"));
        assert!(scrubbed.contains("[REDACTED]"));
    }
}
