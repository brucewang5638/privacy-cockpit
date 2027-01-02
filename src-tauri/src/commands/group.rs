//! 分组配置相关命令

use crate::modules::group_settings::{self, GroupSettings};
use std::collections::HashMap;

fn refresh_tray_menu(app: &tauri::AppHandle) {
    if let Err(err) = crate::modules::tray::update_tray_menu(app) {
        crate::modules::logger::log_warn(&format!("[GroupSettings] 更新托盘菜单失败: {}", err));
    }
}

/// 获取分组配置
#[tauri::command]
pub fn get_group_settings() -> Result<GroupSettings, String> {
    Ok(group_settings::load_group_settings())
}

/// 保存分组配置
#[tauri::command]
#[allow(non_snake_case)]
pub fn save_group_settings(
    app: tauri::AppHandle,
    groupMappings: HashMap<String, String>,
    groupNames: HashMap<String, String>,
    groupOrder: Vec<String>,
) -> Result<(), String> {
    let mut settings = group_settings::load_group_settings();
    settings.group_mappings = groupMappings;
    settings.group_names = groupNames;
    settings.group_order = groupOrder;
    settings.updated_at = chrono::Utc::now().timestamp_millis();
    settings.updated_by = group_settings::ConfigSource::Desktop;

    group_settings::update_group_settings(settings)?;
    refresh_tray_menu(&app);
    Ok(())
}

/// 设置模型的分组
#[tauri::command]
#[allow(non_snake_case)]
pub fn set_model_group(
    app: tauri::AppHandle,
    modelId: String,
    groupId: String,
) -> Result<(), String> {
    let mut settings = group_settings::load_group_settings();
    settings.set_model_group(&modelId, &groupId);
    group_settings::update_group_settings(settings)?;
    refresh_tray_menu(&app);
    Ok(())
}

/// 移除模型的分组
#[tauri::command]
#[allow(non_snake_case)]
pub fn remove_model_group(app: tauri::AppHandle, modelId: String) -> Result<(), String> {
    let mut settings = group_settings::load_group_settings();
    settings.remove_model_group(&modelId);
    group_settings::update_group_settings(settings)?;
    refresh_tray_menu(&app);
    Ok(())
}

/// 设置分组名称
#[tauri::command]
#[allow(non_snake_case)]
pub fn set_group_name(app: tauri::AppHandle, groupId: String, name: String) -> Result<(), String> {
    let mut settings = group_settings::load_group_settings();
    settings.set_group_name(&groupId, &name);
    group_settings::update_group_settings(settings)?;
    refresh_tray_menu(&app);
    Ok(())
}

/// 删除分组
#[tauri::command]
#[allow(non_snake_case)]
pub fn delete_group(app: tauri::AppHandle, groupId: String) -> Result<(), String> {
    let mut settings = group_settings::load_group_settings();
    settings.delete_group(&groupId);
    group_settings::update_group_settings(settings)?;
    refresh_tray_menu(&app);
    Ok(())
}

/// 更新分组排序
#[tauri::command]
pub fn update_group_order(app: tauri::AppHandle, order: Vec<String>) -> Result<(), String> {
    let mut settings = group_settings::load_group_settings();
    settings.set_group_order(order);
    group_settings::update_group_settings(settings)?;
    refresh_tray_menu(&app);
    Ok(())
}
