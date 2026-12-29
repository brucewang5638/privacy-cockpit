//! Tauri commands for all-Agent disk usage accounting and whitelisted safe cleanup.

use std::path::PathBuf;

use crate::modules::agent_data_manager::{self, AgentCleanupReport, AgentDataOverview};

#[tauri::command]
pub async fn agent_data_scan_overview() -> Result<AgentDataOverview, String> {
    tauri::async_runtime::spawn_blocking(agent_data_manager::scan_all_agents)
        .await
        .map_err(|e| format!("扫描 Agent 数据占用失败: {e}"))
}

#[tauri::command]
pub async fn agent_data_clean_targets(
    target_ids: Vec<String>,
    allow_sessions: bool,
) -> Result<AgentCleanupReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        agent_data_manager::clean_targets(&target_ids, allow_sessions)
    })
    .await
    .map_err(|e| format!("执行数据清理失败: {e}"))
}

#[tauri::command]
pub fn agent_data_open_path(path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("路径不能为空".to_string());
    }
    let target = PathBuf::from(trimmed);
    if !target.exists() {
        return Err(format!("目录不存在: {}", target.display()));
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("无法打开资源管理器: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("无法打开访达: {e}"))?;
        return Ok(());
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&target)
            .spawn()
            .map_err(|e| format!("无法打开文件管理器: {e}"))?;
        return Ok(());
    }
}
