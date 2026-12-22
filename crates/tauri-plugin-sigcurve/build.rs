const COMMANDS: &[&str] = &[
    "vault_get_root",
    "vault_set_root",
    "vault_read_workspace",
    "vault_write_workspace",
    "vault_read_bytes",
    "vault_write_bytes",
    "vault_list_files",
    "get_strict_offline",
    "set_strict_offline",
    "notion_api_request",
    "eln_api_request",
    "llm_api_request",
    "get_opened_files",
    "read_opened_file",
    "get_platform_info",
];

fn main() {
    tauri_plugin::Builder::new(COMMANDS).build();
}
