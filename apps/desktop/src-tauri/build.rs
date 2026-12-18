use std::path::Path;

const REQUIRED_ICONS: &[&str] = &[
    "icons/32x32.png",
    "icons/128x128.png",
    "icons/128x128@2x.png",
    "icons/icon.png",
    "icons/icon.icns",
    "icons/icon.ico",
];

const REQUIRED_RESOURCES: &[&str] = &[
    "resources/cli/index.mjs",
    "resources/mcp/index.mjs",
];

fn main() {
    println!("cargo:rerun-if-changed=tauri.conf.json");
    println!("cargo:rerun-if-changed=capabilities");
    println!("cargo:rerun-if-changed=icons");
    println!("cargo:rerun-if-changed=resources");
    for icon in REQUIRED_ICONS {
        println!("cargo:rerun-if-changed={icon}");
    }
    for res in REQUIRED_RESOURCES {
        println!("cargo:rerun-if-changed={res}");
    }

    let icons_ready = REQUIRED_ICONS.iter().all(|rel| Path::new(rel).exists());
    let resources_ready = REQUIRED_RESOURCES.iter().all(|rel| Path::new(rel).exists());

    // In release or custom-protocol builds, always invoke tauri_build::build() so missing
    // icons or bundled CLI/MCP resources fail loudly. During early debug/test runs before
    // `npm run build:desktop-resources` has been executed, skip tauri_build::build() cleanly
    // so `cargo test` remains runnable standalone.
    let force_tauri_build = std::env::var("PROFILE").as_deref() == Ok("release")
        || std::env::var("CARGO_FEATURE_CUSTOM_PROTOCOL").is_ok();

    if (icons_ready && resources_ready) || force_tauri_build {
        tauri_build::build();
        println!("cargo:rustc-cfg=has_tauri_context");
    } else {
        println!(
            "cargo:warning=SigCurve desktop icons or bundled CLI/MCP resources not yet present; skipping tauri_build::build() for debug/test build."
        );
    }
}
