//! Tauri IPC commands for the unified local profiling index (M1).

use tauri::AppHandle;

use crate::modules::profiling_index::{
    self,
    types::{
        ProfilingIndexStatus, ProfilingQueryRequest, ProfilingQueryResponse, ProfilingSyncRequest,
    },
};

#[tauri::command]
pub async fn profiling_query_index(
    request: ProfilingQueryRequest,
) -> Result<ProfilingQueryResponse, String> {
    tauri::async_runtime::spawn_blocking(move || profiling_index::query_index(request))
        .await
        .map_err(|e| format!("查询画像索引失败: {e}"))?
}

#[tauri::command]
pub async fn profiling_get_index_status() -> Result<ProfilingIndexStatus, String> {
    tauri::async_runtime::spawn_blocking(profiling_index::get_index_status)
        .await
        .map_err(|e| format!("获取画像索引状态失败: {e}"))?
}

#[tauri::command]
pub async fn profiling_start_index_sync(
    app: AppHandle,
    request: Option<ProfilingSyncRequest>,
) -> Result<ProfilingIndexStatus, String> {
    let req = request.unwrap_or_default();
    profiling_index::start_index_sync(Some(app), req)
}

#[tauri::command]
pub fn profiling_pause_index_sync() -> Result<(), String> {
    profiling_index::pause_sync();
    Ok(())
}

#[tauri::command]
pub async fn profiling_clear_index() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(profiling_index::clear_index)
        .await
        .map_err(|e| format!("清空画像索引失败: {e}"))?
}
