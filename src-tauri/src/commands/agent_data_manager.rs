//! Tauri commands for fast cached/streaming all-Agent disk accounting,
//! per-Agent session inspection, ultra-safe cleanup, and portable backup export/import.

use std::path::PathBuf;

use tauri::{AppHandle, Emitter};

use crate::modules::agent_data_backup::{
    self, BackupImportPreview, ExportBackupReport, ExportBackupRequest, ImportBackupReport,
    ImportBackupRequest, LocalBackupSnapshot,
};
use crate::modules::agent_data_manager::{
    self, AgentCleanupReport, AgentDataOverview, AgentStorageEntry, DataManagerAuditEntry,
    DeleteMode,
};
use crate::modules::agent_data_sessions::{self, AgentSessionListResponse};

pub const SCAN_PROGRESS_EVENT: &str = "agent-data:scan-progress";

#[tauri::command]
pub async fn agent_data_get_cached_overview() -> Result<Option<AgentDataOverview>, String> {
    tauri::async_runtime::spawn_blocking(agent_data_manager::get_cached_overview)
        .await
        .map_err(|e| format!("读取缓存扫描结果失败: {e}"))
}

#[tauri::command]
pub async fn agent_data_scan_overview(
    app: AppHandle,
    scan_id: Option<String>,
) -> Result<AgentDataOverview, String> {
    let sid = scan_id.unwrap_or_else(|| "default".to_string());
    tauri::async_runtime::spawn_blocking(move || {
        agent_data_manager::scan_all_agents_with_progress(sid, move |evt| {
            let _ = app.emit(SCAN_PROGRESS_EVENT, &evt);
        })
    })
    .await
    .map_err(|e| format!("扫描 Agent 数据占用失败: {e}"))
}

#[tauri::command]
pub async fn agent_data_scan_single_agent(agent_id: String) -> Result<AgentDataOverview, String> {
    tauri::async_runtime::spawn_blocking(move || agent_data_manager::scan_single_agent(&agent_id))
        .await
        .map_err(|e| format!("刷新单个 Agent 数据失败: {e}"))?
}

#[tauri::command]
pub async fn agent_data_clean_targets(
    target_ids: Vec<String>,
    allow_sessions: bool,
    _delete_mode: Option<String>,
    backup_before_delete: Option<bool>,
) -> Result<AgentCleanupReport, String> {
    let backup = backup_before_delete.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        // IPC always moves files to the OS Recycle Bin; permanent deletion is disabled.
        agent_data_manager::clean_targets_with_options(
            &target_ids,
            allow_sessions,
            DeleteMode::Trash,
            backup,
        )
    })
    .await
    .map_err(|e| format!("执行数据清理失败: {e}"))?
}

#[tauri::command]
pub async fn agent_data_list_sessions(agent_id: String) -> Result<AgentSessionListResponse, String> {
    tauri::async_runtime::spawn_blocking(move || agent_data_sessions::list_agent_sessions(&agent_id))
        .await
        .map_err(|e| format!("读取会话列表失败: {e}"))?
}

#[tauri::command]
pub async fn agent_data_delete_sessions(
    agent_id: String,
    session_paths: Vec<String>,
    _delete_mode: Option<String>,
    backup_before_delete: Option<bool>,
) -> Result<AgentCleanupReport, String> {
    let backup = backup_before_delete.unwrap_or(true);
    tauri::async_runtime::spawn_blocking(move || {
        // IPC always moves sessions to the OS Recycle Bin; permanent deletion is disabled.
        agent_data_sessions::delete_agent_sessions(
            &agent_id,
            &session_paths,
            DeleteMode::Trash,
            backup,
        )
    })
    .await
    .map_err(|e| format!("删除会话失败: {e}"))?
}

#[tauri::command]
pub async fn agent_data_export_backup(
    request: ExportBackupRequest,
) -> Result<ExportBackupReport, String> {
    tauri::async_runtime::spawn_blocking(move || agent_data_backup::export_agent_backup(&request))
        .await
        .map_err(|e| format!("导出备份失败: {e}"))?
}

#[tauri::command]
pub async fn agent_data_preview_backup(
    archive_path: String,
) -> Result<BackupImportPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        agent_data_backup::preview_agent_backup(&archive_path)
    })
    .await
    .map_err(|e| format!("预览备份包失败: {e}"))?
}

#[tauri::command]
pub async fn agent_data_import_backup(
    request: ImportBackupRequest,
) -> Result<ImportBackupReport, String> {
    tauri::async_runtime::spawn_blocking(move || agent_data_backup::import_agent_backup(&request))
        .await
        .map_err(|e| format!("导入备份失败: {e}"))?
}

#[tauri::command]
pub async fn agent_data_list_backups() -> Result<Vec<LocalBackupSnapshot>, String> {
    tauri::async_runtime::spawn_blocking(agent_data_backup::list_local_backups)
        .await
        .map_err(|e| format!("读取本地备份列表失败: {e}"))?
}

#[tauri::command]
pub async fn agent_data_delete_backup(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || agent_data_backup::delete_local_backup(&path))
        .await
        .map_err(|e| format!("删除备份快照失败: {e}"))?
}

#[tauri::command]
pub async fn agent_data_list_audit_logs(
    limit: Option<usize>,
) -> Result<Vec<DataManagerAuditEntry>, String> {
    let lim = limit.unwrap_or(50);
    tauri::async_runtime::spawn_blocking(move || agent_data_manager::list_audit_logs(lim))
        .await
        .map_err(|e| format!("读取操作审计日志失败: {e}"))
}

#[tauri::command]
pub async fn self_app_scan_storage() -> Result<AgentStorageEntry, String> {
    tauri::async_runtime::spawn_blocking(agent_data_manager::scan_self_app_storage)
        .await
        .map_err(|e| format!("扫描隐私工作台自身占用失败: {e}"))
}

#[tauri::command]
pub async fn self_app_clean_targets(
    target_ids: Vec<String>,
) -> Result<AgentCleanupReport, String> {
    tauri::async_runtime::spawn_blocking(move || {
        // IPC always moves files to the OS Recycle Bin; permanent deletion is disabled.
        agent_data_manager::clean_self_app_targets(&target_ids, DeleteMode::Trash)
    })
    .await
    .map_err(|e| format!("清理隐私工作台自身缓存失败: {e}"))?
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
