//! Disabled stub for archived `codex_wakeup` (moved to `legacy-bak/`).
//! Preserves only the lightweight CLI directory search helper used by CodeBuddy/Qoder.
#![allow(dead_code, unused_variables)]

use std::path::PathBuf;

pub const DEFAULT_PROMPT: &str = "hi";
pub const DEFAULT_WAKEUP_MODEL: &str = "gpt-5";

#[derive(Debug, Clone, Default)]
pub struct CodexCliResolvedRuntime {
    pub binary_path: String,
    pub node_path: Option<String>,
    pub source: String,
    pub(crate) version: String,
}

#[derive(Debug, Clone, Default)]
pub struct CodexWakeupRuntimeConfig {
    pub codex_cli_path: Option<String>,
    pub node_path: Option<String>,
}

pub(crate) fn collect_runtime_search_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        for p in std::env::split_paths(&path_var) {
            if !p.as_os_str().is_empty() && !dirs.contains(&p) {
                dirs.push(p);
            }
        }
    }
    if let Some(home) = dirs::home_dir() {
        for rel in [".local/bin", ".npm-global/bin", ".volta/bin", ".cargo/bin"] {
            let cand = home.join(rel);
            if cand.is_dir() && !dirs.contains(&cand) {
                dirs.push(cand);
            }
        }
        #[cfg(target_os = "windows")]
        if let Some(appdata) = dirs::data_dir() {
            let npm = appdata.join("npm");
            if npm.is_dir() && !dirs.contains(&npm) {
                dirs.push(npm);
            }
        }
        #[cfg(target_os = "macos")]
        for abs in ["/opt/homebrew/bin", "/usr/local/bin"] {
            let cand = PathBuf::from(abs);
            if cand.is_dir() && !dirs.contains(&cand) {
                dirs.push(cand);
            }
        }
    }
    dirs
}

pub fn load_runtime_config() -> Result<CodexWakeupRuntimeConfig, String> {
    Ok(CodexWakeupRuntimeConfig::default())
}

pub fn resolve_cli_runtime() -> Result<CodexCliResolvedRuntime, String> {
    Err("CLI_PATH_NOT_FOUND:codex_cli".to_string())
}

#[cfg(any(unix, windows))]
pub(crate) fn build_resolved_cli_command() -> Result<std::process::Command, String> {
    Err("CLI_PATH_NOT_FOUND:codex_cli".to_string())
}

pub async fn remove_deleted_accounts_from_tasks(_account_ids: &[String]) -> Result<(), String> {
    Ok(())
}

pub fn is_codex_model_before_5_5(_model: &str) -> bool {
    false
}

pub fn is_team_like_plan(plan: Option<&str>) -> bool {
    let Some(p) = plan else { return false };
    let lower = p.trim().to_ascii_lowercase();
    lower.contains("team") || lower.contains("enterprise") || lower.contains("business")
}
