// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(any(target_os = "linux", test))]
fn should_disable_dmabuf_renderer(
    nvidia_version_path: &std::path::Path,
    dri_dir: &std::path::Path,
) -> bool {
    let has_nvidia = nvidia_version_path.exists();
    let has_dri_render_node = std::fs::read_dir(dri_dir)
        .ok()
        .map(|entries| {
            entries.flatten().any(|entry| {
                let name = entry.file_name();
                name.to_string_lossy().starts_with("renderD")
            })
        })
        .unwrap_or(false);

    has_nvidia || !has_dri_render_node
}

#[cfg(target_os = "linux")]
fn configure_linux_webview_env() {
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_some() {
        return;
    }

    if should_disable_dmabuf_renderer(
        std::path::Path::new("/proc/driver/nvidia/version"),
        std::path::Path::new("/dev/dri"),
    ) {
        // Avoid WebKitGTK DMA-BUF blank screens on Wayland + NVIDIA and GBM crashes
        // in headless / containerized environments lacking /dev/dri/renderD* nodes.
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

fn main() {
    #[cfg(target_os = "linux")]
    configure_linux_webview_env();
    sigcurve_desktop_lib::run();
}

#[cfg(test)]
mod tests {
    use super::should_disable_dmabuf_renderer;
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn disables_dmabuf_when_nvidia_present_or_dri_lacks_render_nodes() {
        let dir = tempdir().unwrap();
        let nvidia_path = dir.path().join("nvidia_version");
        let missing_dri = dir.path().join("no_dri");
        let dri_dir = dir.path().join("dri");
        fs::create_dir_all(&dri_dir).unwrap();

        // Missing /dev/dri -> disable DMA-BUF
        assert!(should_disable_dmabuf_renderer(&nvidia_path, &missing_dri));

        // Empty /dev/dri (no renderD* node) -> disable DMA-BUF
        assert!(should_disable_dmabuf_renderer(&nvidia_path, &dri_dir));

        // Only card0 without renderD* -> still lacks render nodes -> disable DMA-BUF
        fs::write(dri_dir.join("card0"), b"").unwrap();
        assert!(should_disable_dmabuf_renderer(&nvidia_path, &dri_dir));

        // With renderD128 and no NVIDIA driver -> keep DMA-BUF enabled
        fs::write(dri_dir.join("renderD128"), b"").unwrap();
        assert!(!should_disable_dmabuf_renderer(&nvidia_path, &dri_dir));

        // With renderD128 AND NVIDIA driver present -> disable DMA-BUF
        fs::write(&nvidia_path, b"NVRM version: Linux").unwrap();
        assert!(should_disable_dmabuf_renderer(&nvidia_path, &dri_dir));
    }
}
