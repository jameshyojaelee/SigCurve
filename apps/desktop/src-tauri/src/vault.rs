use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::UNIX_EPOCH;
use thiserror::Error;

pub const MAX_VAULT_FILE_BYTES: u64 = 64 * 1024 * 1024; // 64 MiB

#[cfg(any(target_os = "macos", target_os = "ios"))]
const UNIX_OPEN_NOFOLLOW_NONBLOCK: i32 = 0x0100 | 0x0004; // O_NOFOLLOW | O_NONBLOCK
#[cfg(all(target_os = "linux", any(target_arch = "aarch64", target_arch = "arm")))]
const UNIX_OPEN_NOFOLLOW_NONBLOCK: i32 = 0o100000 | 0o4000;
#[cfg(all(target_os = "linux", not(any(target_arch = "aarch64", target_arch = "arm"))))]
const UNIX_OPEN_NOFOLLOW_NONBLOCK: i32 = 0o400000 | 0o4000;

/// Opens and reads a regular file with `O_NOFOLLOW | O_NONBLOCK` on Unix, verifying `is_file()`
/// on the opened descriptor and capping bytes read at `max_bytes` via `Read::take`.
pub fn read_bounded_regular_file(path: &Path, max_bytes: u64) -> Result<Vec<u8>, VaultError> {
    let lmeta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == ErrorKind::NotFound => {
            return Err(VaultError::NotFound(path.display().to_string()));
        }
        Err(e) => return Err(VaultError::Io(e)),
    };
    if lmeta.file_type().is_symlink() {
        return Err(VaultError::SymlinkNotAllowed(path.display().to_string()));
    }
    if !lmeta.file_type().is_file() {
        return Err(VaultError::InvalidPath(format!(
            "path is not a regular file: {}",
            path.display()
        )));
    }

    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "linux"))]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(UNIX_OPEN_NOFOLLOW_NONBLOCK);
    }

    let file = opts.open(path)?;
    let fmeta = file.metadata()?;
    if !fmeta.is_file() {
        return Err(VaultError::InvalidPath(format!(
            "opened descriptor is not a regular file: {}",
            path.display()
        )));
    }
    if fmeta.len() > max_bytes {
        return Err(VaultError::InvalidPath(format!(
            "file exceeds maximum allowed size of {max_bytes} bytes: {}",
            path.display()
        )));
    }

    let cap = (fmeta.len() as usize).min(max_bytes as usize);
    let mut buf = Vec::with_capacity(cap);
    file.take(max_bytes.saturating_add(1)).read_to_end(&mut buf)?;
    if (buf.len() as u64) > max_bytes {
        return Err(VaultError::InvalidPath(format!(
            "file stream exceeded maximum allowed size of {max_bytes} bytes: {}",
            path.display()
        )));
    }
    Ok(buf)
}

static TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

fn validate_workspace_extension(path: &Path) -> Result<(), VaultError> {
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| {
            VaultError::InvalidPath(format!(
                "workspace file must end with .sigcurve.json or .sigcurve: {}",
                path.display()
            ))
        })?;
    let lower = file_name.to_ascii_lowercase();
    let is_sigcurve_json = lower.ends_with(".sigcurve.json") && lower != ".sigcurve.json";
    let is_sigcurve = lower.ends_with(".sigcurve") && lower != ".sigcurve";
    if !is_sigcurve_json && !is_sigcurve {
        return Err(VaultError::InvalidPath(format!(
            "workspace file must end with .sigcurve.json or .sigcurve: {}",
            path.display()
        )));
    }
    Ok(())
}

fn supported_data_extension(path: &Path) -> Option<String> {
    let file_name = path.file_name()?.to_str()?;
    let lower = file_name.to_ascii_lowercase();
    if lower.ends_with(".sigcurve.json") && lower != ".sigcurve.json" {
        return Some("sigcurve.json".to_string());
    }
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    match ext.as_str() {
        "sigcurve" | "pzfx" | "prism" | "csv" | "tsv" | "xlsx" => Some(ext),
        _ => None,
    }
}

#[derive(Debug, Error)]
pub enum VaultError {
    #[error("path escapes vault boundary: {0}")]
    OutsideVault(String),
    #[error("invalid vault path: {0}")]
    InvalidPath(String),
    #[error("vault entry not found: {0}")]
    NotFound(String),
    #[error("refusing to operate on symbolic link: {0}")]
    SymlinkNotAllowed(String),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("JSON serialization error: {0}")]
    Json(#[from] serde_json::Error),
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultFileEntry {
    pub relative_path: String,
    pub name: String,
    pub extension: String,
    pub size_bytes: u64,
    pub modified_unix_ms: u64,
}

/// Local filesystem workspace vault with canonical path containment, symlink defenses,
/// and atomic persistence.
#[derive(Debug, Clone)]
pub struct WorkspaceVault {
    root: PathBuf,
}

impl WorkspaceVault {
    pub fn open(root: impl AsRef<Path>) -> Result<Self, VaultError> {
        let root_ref = root.as_ref();
        if !root_ref.exists() {
            return Err(VaultError::NotFound(root_ref.display().to_string()));
        }
        let canon = fs::canonicalize(root_ref)?;
        if !canon.is_dir() {
            return Err(VaultError::InvalidPath(format!(
                "vault root is not a directory: {}",
                canon.display()
            )));
        }
        Ok(Self { root: canon })
    }

    pub fn open_or_create(root: impl AsRef<Path>) -> Result<Self, VaultError> {
        fs::create_dir_all(root.as_ref())?;
        Self::open(root)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Resolves `requested` inside the vault root while blocking:
    /// - parent-directory traversal (`..`)
    /// - absolute paths outside the vault
    /// - NUL bytes / empty paths
    /// - symlinks (including intermediate directory symlinks and dangling symlinks)
    ///   pointing outside the canonical vault root.
    pub fn resolve_contained(&self, requested: impl AsRef<Path>) -> Result<PathBuf, VaultError> {
        let req = requested.as_ref();
        let raw_str = req.to_string_lossy();
        if raw_str.is_empty() || raw_str.contains('\0') {
            return Err(VaultError::InvalidPath(
                "path must be non-empty and must not contain NUL bytes".to_string(),
            ));
        }

        // Convert absolute paths inside the vault to relative paths; reject external absolute paths.
        let relative: PathBuf = if req.is_absolute() {
            if let Ok(stripped) = req.strip_prefix(&self.root) {
                stripped.to_path_buf()
            } else {
                // Attempt canonical match of the existing prefix (e.g. /var vs /private/var on macOS).
                let mut existing_prefix = req.to_path_buf();
                let mut tail_components = Vec::new();
                while !existing_prefix.exists() && existing_prefix.symlink_metadata().is_err() {
                    if let Some(name) = existing_prefix.file_name() {
                        tail_components.push(name.to_os_string());
                    } else {
                        return Err(VaultError::OutsideVault(req.display().to_string()));
                    }
                    if !existing_prefix.pop() {
                        return Err(VaultError::OutsideVault(req.display().to_string()));
                    }
                }
                let canon_prefix = fs::canonicalize(&existing_prefix)
                    .map_err(|_| VaultError::OutsideVault(req.display().to_string()))?;
                if !canon_prefix.starts_with(&self.root) {
                    return Err(VaultError::OutsideVault(req.display().to_string()));
                }
                let mut rel = canon_prefix
                    .strip_prefix(&self.root)
                    .map_err(|_| VaultError::OutsideVault(req.display().to_string()))?
                    .to_path_buf();
                for seg in tail_components.into_iter().rev() {
                    rel.push(seg);
                }
                rel
            }
        } else {
            req.to_path_buf()
        };

        let mut current = self.root.clone();
        let mut saw_component = false;

        for comp in relative.components() {
            match comp {
                Component::CurDir => {}
                Component::Normal(seg) => {
                    saw_component = true;
                    current.push(seg);

                    // Inspect with symlink_metadata so even dangling symlinks are detected.
                    if let Ok(meta) = fs::symlink_metadata(&current) {
                        if meta.file_type().is_symlink() {
                            // Reject dangling symlinks or symlinks resolving outside the vault.
                            let canon = fs::canonicalize(&current)
                                .map_err(|_| VaultError::OutsideVault(req.display().to_string()))?;
                            if !canon.starts_with(&self.root) {
                                return Err(VaultError::OutsideVault(req.display().to_string()));
                            }
                            current = canon;
                        } else if let Ok(canon) = fs::canonicalize(&current) {
                            if !canon.starts_with(&self.root) {
                                return Err(VaultError::OutsideVault(req.display().to_string()));
                            }
                            current = canon;
                        }
                    }
                }
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    return Err(VaultError::OutsideVault(req.display().to_string()));
                }
            }
        }

        if !saw_component {
            return Err(VaultError::InvalidPath(
                "path must reference a file inside the vault".to_string(),
            ));
        }

        if !current.starts_with(&self.root) {
            return Err(VaultError::OutsideVault(req.display().to_string()));
        }

        Ok(current)
    }

    /// Writes raw bytes atomically via a unique same-directory temp file + `sync_all` + `rename`.
    /// Refuses overwriting directories or symlinks.
    pub fn write_bytes_atomic(
        &self,
        rel_path: impl AsRef<Path>,
        bytes: &[u8],
    ) -> Result<PathBuf, VaultError> {
        let target = self.resolve_contained(rel_path.as_ref())?;
        if let Ok(meta) = fs::symlink_metadata(&target) {
            if meta.file_type().is_symlink() {
                return Err(VaultError::SymlinkNotAllowed(target.display().to_string()));
            }
            if meta.is_dir() {
                return Err(VaultError::InvalidPath(format!(
                    "refusing to overwrite directory: {}",
                    target.display()
                )));
            }
        }

        let parent = target
            .parent()
            .ok_or_else(|| VaultError::InvalidPath("target path has no parent".to_string()))?;

        fs::create_dir_all(parent)?;
        let canon_parent = fs::canonicalize(parent)?;
        if !canon_parent.starts_with(&self.root) {
            return Err(VaultError::OutsideVault(
                rel_path.as_ref().display().to_string(),
            ));
        }

        let file_name = target
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| VaultError::InvalidPath("invalid target file name".to_string()))?;

        let pid = std::process::id();
        let (tmp_path, mut tmp_file) = loop {
            let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
            let candidate = canon_parent.join(format!(".{file_name}.{pid}.{seq}.tmp"));
            match fs::symlink_metadata(&candidate) {
                Ok(_) => continue,
                Err(e) if e.kind() == ErrorKind::NotFound => {}
                Err(e) => return Err(VaultError::Io(e)),
            }
            match OpenOptions::new().write(true).create_new(true).open(&candidate) {
                Ok(f) => break (candidate, f),
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(VaultError::Io(e)),
            }
        };

        let write_result = (|| -> Result<(), VaultError> {
            tmp_file.write_all(bytes)?;
            tmp_file.flush()?;
            tmp_file.sync_all()?;
            Ok(())
        })();
        drop(tmp_file);

        if let Err(err) = write_result {
            let _ = fs::remove_file(&tmp_path);
            return Err(err);
        }

        // Re-check right before rename so symlink swaps cannot redirect writes.
        if let Ok(meta) = fs::symlink_metadata(&target) {
            if meta.file_type().is_symlink() {
                let _ = fs::remove_file(&tmp_path);
                return Err(VaultError::SymlinkNotAllowed(target.display().to_string()));
            }
            if meta.is_dir() {
                let _ = fs::remove_file(&tmp_path);
                return Err(VaultError::InvalidPath(format!(
                    "refusing to overwrite directory: {}",
                    target.display()
                )));
            }
        }

        if let Err(err) = fs::rename(&tmp_path, &target) {
            let _ = fs::remove_file(&tmp_path);
            return Err(VaultError::Io(err));
        }

        Ok(target)
    }

    /// Reads and parses a `.sigcurve.json` or `.sigcurve` workspace file inside the vault.
    pub fn read_workspace(
        &self,
        rel_path: impl AsRef<Path>,
    ) -> Result<serde_json::Value, VaultError> {
        validate_workspace_extension(rel_path.as_ref())?;
        let target = self.resolve_contained(rel_path.as_ref())?;
        validate_workspace_extension(&target)?;
        let raw_bytes = read_bounded_regular_file(&target, MAX_VAULT_FILE_BYTES)?;
        let parsed: serde_json::Value = serde_json::from_slice(&raw_bytes)?;
        Ok(parsed)
    }

    /// Serializes and atomically writes a `.sigcurve.json` or `.sigcurve` workspace file inside the vault.
    pub fn write_workspace(
        &self,
        rel_path: impl AsRef<Path>,
        workspace: &serde_json::Value,
    ) -> Result<PathBuf, VaultError> {
        validate_workspace_extension(rel_path.as_ref())?;
        let target = self.resolve_contained(rel_path.as_ref())?;
        validate_workspace_extension(&target)?;
        let mut serialized = serde_json::to_string_pretty(workspace)?;
        serialized.push('\n');
        self.write_bytes_atomic(rel_path, serialized.as_bytes())
    }

    /// Reads raw bytes from a contained file in the vault.
    pub fn read_bytes(&self, rel_path: impl AsRef<Path>) -> Result<Vec<u8>, VaultError> {
        let target = self.resolve_contained(rel_path.as_ref())?;
        read_bounded_regular_file(&target, MAX_VAULT_FILE_BYTES)
    }

    /// Recursively lists supported SigCurve workspace and scientific data files
    /// (`.sigcurve.json`, `.sigcurve`, `.pzfx`, `.prism`, `.csv`, `.tsv`, `.xlsx`)
    /// strictly contained inside the vault.
    pub fn list_data_files(&self) -> Result<Vec<VaultFileEntry>, VaultError> {
        let mut entries = Vec::new();
        let mut visited_dirs = HashSet::new();
        self.walk_data_files(&self.root, &mut visited_dirs, &mut entries)?;
        entries.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
        Ok(entries)
    }

    fn walk_data_files(
        &self,
        dir: &Path,
        visited_dirs: &mut HashSet<PathBuf>,
        out: &mut Vec<VaultFileEntry>,
    ) -> Result<(), VaultError> {
        let canon_dir = match fs::canonicalize(dir) {
            Ok(p) if p.starts_with(&self.root) => p,
            _ => return Ok(()),
        };
        if !visited_dirs.insert(canon_dir) {
            return Ok(());
        }

        for entry_res in fs::read_dir(dir)? {
            let entry = entry_res?;
            let file_name = entry.file_name();
            let name_str = file_name.to_string_lossy();
            if name_str.starts_with('.') {
                continue;
            }

            let path = entry.path();
            // Skip symlinks pointing outside the vault or dangling symlinks.
            let canon = match fs::canonicalize(&path) {
                Ok(p) if p.starts_with(&self.root) => p,
                _ => continue,
            };

            let meta = match fs::metadata(&canon) {
                Ok(m) => m,
                Err(_) => continue,
            };

            if meta.is_dir() {
                self.walk_data_files(&canon, visited_dirs, out)?;
            } else if meta.is_file() {
                if let Some(ext) = supported_data_extension(&path) {
                    let rel = path
                        .strip_prefix(&self.root)
                        .unwrap_or(&path)
                        .to_string_lossy()
                        .replace('\\', "/");
                    let modified_unix_ms = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_millis() as u64)
                        .unwrap_or(0);
                    out.push(VaultFileEntry {
                        relative_path: rel,
                        name: name_str.into_owned(),
                        extension: ext,
                        size_bytes: meta.len(),
                        modified_unix_ms,
                    });
                }
            }
        }

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn resolves_valid_nested_paths_inside_vault() {
        let dir = tempdir().unwrap();
        let vault = WorkspaceVault::open(dir.path()).unwrap();

        let p = vault
            .resolve_contained("experiments/dose-response/ic50.sigcurve.json")
            .unwrap();
        assert!(p.starts_with(vault.root()));
        assert!(p.ends_with("experiments/dose-response/ic50.sigcurve.json"));

        // Canonical absolute path inside vault is also accepted.
        let abs = vault.root().join("experiments/study.sigcurve");
        let resolved_abs = vault.resolve_contained(&abs).unwrap();
        assert_eq!(resolved_abs, abs);
    }

    #[test]
    fn blocks_parent_traversal_external_absolute_nul_and_empty_paths() {
        let dir = tempdir().unwrap();
        let vault = WorkspaceVault::open(dir.path()).unwrap();

        assert!(matches!(
            vault.resolve_contained("../secret.sigcurve.json"),
            Err(VaultError::OutsideVault(_))
        ));
        assert!(matches!(
            vault.resolve_contained("nested/../../secret.sigcurve.json"),
            Err(VaultError::OutsideVault(_))
        ));
        assert!(matches!(
            vault.resolve_contained("/etc/passwd"),
            Err(VaultError::OutsideVault(_))
        ));
        assert!(matches!(
            vault.resolve_contained("bad\0name.sigcurve.json"),
            Err(VaultError::InvalidPath(_))
        ));
        assert!(matches!(
            vault.resolve_contained(""),
            Err(VaultError::InvalidPath(_))
        ));
        assert!(matches!(
            vault.resolve_contained("."),
            Err(VaultError::InvalidPath(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn blocks_symlink_file_directory_and_dangling_escapes() {
        use std::os::unix::fs::symlink;

        let vault_dir = tempdir().unwrap();
        let outside_dir = tempdir().unwrap();
        let outside_file = outside_dir.path().join("outside.sigcurve.json");
        fs::write(&outside_file, r#"{"secret": true}"#).unwrap();

        let file_link = vault_dir.path().join("escaped.sigcurve.json");
        symlink(&outside_file, &file_link).unwrap();

        let dir_link = vault_dir.path().join("escaped_dir");
        symlink(outside_dir.path(), &dir_link).unwrap();

        let dangling_link = vault_dir.path().join("dangling.sigcurve.json");
        symlink(
            outside_dir.path().join("does_not_exist.sigcurve.json"),
            &dangling_link,
        )
        .unwrap();

        let vault = WorkspaceVault::open(vault_dir.path()).unwrap();

        assert!(matches!(
            vault.resolve_contained("escaped.sigcurve.json"),
            Err(VaultError::OutsideVault(_))
        ));
        assert!(matches!(
            vault.resolve_contained("escaped_dir/new_workspace.sigcurve.json"),
            Err(VaultError::OutsideVault(_))
        ));
        assert!(matches!(
            vault.resolve_contained("dangling.sigcurve.json"),
            Err(VaultError::OutsideVault(_))
        ));
        assert!(matches!(
            vault.write_workspace(
                "dangling.sigcurve.json",
                &serde_json::json!({"ok": false})
            ),
            Err(VaultError::OutsideVault(_))
        ));
        assert!(matches!(
            vault.read_bytes("escaped.sigcurve.json"),
            Err(VaultError::OutsideVault(_))
        ));
        assert!(!outside_dir
            .path()
            .join("does_not_exist.sigcurve.json")
            .exists());
    }

    #[test]
    fn atomic_workspace_write_and_read_roundtrip_leaves_no_tmp_files() {
        let dir = tempdir().unwrap();
        let vault = WorkspaceVault::open(dir.path()).unwrap();

        let ws = serde_json::json!({
            "schemaVersion": "1.0.0",
            "name": "Kinase Inhibitor IC50 Assay",
            "tables": ["dose_response"]
        });

        let written = vault
            .write_workspace("assays/ic50.sigcurve.json", &ws)
            .unwrap();
        assert!(written.exists());

        let loaded = vault.read_workspace("assays/ic50.sigcurve.json").unwrap();
        assert_eq!(loaded, ws);

        // Also supports .sigcurve extension.
        let ws2 = serde_json::json!({
            "schemaVersion": "1.0.0",
            "name": "Survival Cohort v2"
        });
        vault.write_workspace("assays/survival.sigcurve", &ws2).unwrap();
        assert_eq!(vault.read_workspace("assays/survival.sigcurve").unwrap(), ws2);

        // Overwrite atomically and verify no leftover .tmp files exist.
        vault
            .write_workspace("assays/ic50.sigcurve.json", &ws2)
            .unwrap();
        assert_eq!(vault.read_workspace("assays/ic50.sigcurve.json").unwrap(), ws2);

        let leftover_tmp: Vec<_> = fs::read_dir(vault.root().join("assays"))
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftover_tmp.is_empty());
    }

    #[test]
    fn workspace_read_and_write_require_sigcurve_extension() {
        let dir = tempdir().unwrap();
        let vault = WorkspaceVault::open(dir.path()).unwrap();
        let sample = serde_json::json!({"schemaVersion": "1.0.0"});

        vault
            .write_bytes_atomic("package.json", br#"{"secret": true}"#)
            .unwrap();

        for bad in [
            "package.json",
            "config.json",
            ".sigcurve.json",
            ".sigcurve",
            "notes.txt",
        ] {
            assert!(
                matches!(
                    vault.write_workspace(bad, &sample),
                    Err(VaultError::InvalidPath(_))
                ),
                "write_workspace must reject '{bad}'"
            );
            assert!(
                matches!(vault.read_workspace(bad), Err(VaultError::InvalidPath(_))),
                "read_workspace must reject '{bad}'"
            );
        }
    }

    #[test]
    fn lists_supported_scientific_files_and_skips_hidden_and_external_symlinks() {
        let dir = tempdir().unwrap();
        let outside = tempdir().unwrap();
        let vault = WorkspaceVault::open(dir.path()).unwrap();

        vault
            .write_workspace("studies/ic50.sigcurve.json", &serde_json::json!({"ok": true}))
            .unwrap();
        vault
            .write_bytes_atomic("imports/prism_v9.pzfx", b"<GraphPadPrismFile/>")
            .unwrap();
        vault
            .write_bytes_atomic("imports/prism_v10.prism", b"PK\x03\x04")
            .unwrap();
        vault
            .write_bytes_atomic("imports/plate.csv", b"x,y\n1,2\n")
            .unwrap();
        vault
            .write_bytes_atomic("imports/counts.tsv", b"a\tb\n1\t2\n")
            .unwrap();
        vault
            .write_bytes_atomic("imports/workbook.xlsx", b"PK\x03\x04")
            .unwrap();
        vault
            .write_bytes_atomic("imports/readme.txt", b"ignored")
            .unwrap();
        vault
            .write_bytes_atomic(".hidden.csv", b"ignored")
            .unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let secret_csv = outside.path().join("secret.csv");
            fs::write(&secret_csv, b"secret,1\n").unwrap();
            symlink(&secret_csv, vault.root().join("leak.csv")).unwrap();
            symlink(vault.root(), vault.root().join("loop_dir")).unwrap();
        }
        #[cfg(not(unix))]
        let _ = outside;

        let files = vault.list_data_files().unwrap();
        let rels: Vec<&str> = files.iter().map(|f| f.relative_path.as_str()).collect();
        assert_eq!(
            rels,
            vec![
                "imports/counts.tsv",
                "imports/plate.csv",
                "imports/prism_v10.prism",
                "imports/prism_v9.pzfx",
                "imports/workbook.xlsx",
                "studies/ic50.sigcurve.json",
            ]
        );
        assert_eq!(files.last().unwrap().extension, "sigcurve.json");
        assert_eq!(files.last().unwrap().name, "ic50.sigcurve.json");
    }

    #[test]
    fn vault_file_entry_serializes_exact_camel_case_ipc_schema() {
        let dir = tempdir().unwrap();
        let vault = WorkspaceVault::open(dir.path()).unwrap();
        vault
            .write_workspace("studies/ic50.sigcurve.json", &serde_json::json!({"ok": true}))
            .unwrap();

        let files = vault.list_data_files().unwrap();
        assert_eq!(files.len(), 1);
        let entry = &files[0];
        assert_eq!(entry.relative_path, "studies/ic50.sigcurve.json");
        assert_eq!(entry.name, "ic50.sigcurve.json");
        assert_eq!(entry.extension, "sigcurve.json");
        assert!(entry.size_bytes > 0);

        let serialized = serde_json::to_value(entry).unwrap();
        let obj = serialized.as_object().expect("must serialize as JSON object");
        assert_eq!(obj.len(), 5, "VaultFileEntry must serialize exactly 5 keys");
        assert_eq!(obj.get("relativePath").and_then(|v| v.as_str()), Some("studies/ic50.sigcurve.json"));
        assert_eq!(obj.get("name").and_then(|v| v.as_str()), Some("ic50.sigcurve.json"));
        assert_eq!(obj.get("extension").and_then(|v| v.as_str()), Some("sigcurve.json"));
        assert!(obj.get("sizeBytes").and_then(|v| v.as_u64()).is_some());
        assert!(obj.get("modifiedUnixMs").and_then(|v| v.as_u64()).is_some());
    }
}
