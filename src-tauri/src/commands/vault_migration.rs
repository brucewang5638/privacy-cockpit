//! Tauri commands for privacy-safe local tool discovery, CC Switch / agy-tools migration,
//! and DPAPI-backed custom model provider storage.

use std::path::PathBuf;

use crate::modules::privacy_vault;
use crate::modules::vault_migration::{
    self, AgyToolsPreviewResult, CcSwitchPreviewResult, CustomProviderRecord,
    DiscoveredToolSource, ExistingAccountRef, ExistingProviderRef, MigrationItemResult,
    SaveCustomProviderInput, VaultMigrationReport,
};

#[tauri::command]
pub fn vault_discover_local_tools() -> Vec<DiscoveredToolSource> {
    vault_migration::discover_local_tools()
}

#[tauri::command]
pub fn vault_preview_cc_switch(
    file_path: Option<String>,
    existing_providers: Option<Vec<ExistingProviderRef>>,
    existing_accounts: Option<Vec<ExistingAccountRef>>,
) -> Result<CcSwitchPreviewResult, String> {
    let vault_dir = privacy_vault::app_privacy_dir()?;
    let cc_dir = vault_migration::default_cc_switch_dir();
    let custom_path = file_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    vault_migration::preview_cc_switch_at(
        custom_path.as_deref(),
        &cc_dir,
        &vault_dir,
        &existing_providers.unwrap_or_default(),
        &existing_accounts.unwrap_or_default(),
    )
}

#[tauri::command]
pub fn vault_import_cc_switch(
    file_path: Option<String>,
    selected_provider_ids: Vec<String>,
    selected_account_ids: Vec<String>,
    authorize_api_keys: bool,
    conflict_strategy: Option<String>,
    existing_providers: Option<Vec<ExistingProviderRef>>,
    existing_accounts: Option<Vec<ExistingAccountRef>>,
) -> Result<VaultMigrationReport, String> {
    let vault_dir = privacy_vault::app_privacy_dir()?;
    let cc_dir = vault_migration::default_cc_switch_dir();
    let custom_path = file_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    vault_migration::import_cc_switch_at(
        custom_path.as_deref(),
        &cc_dir,
        &vault_dir,
        &selected_provider_ids,
        &selected_account_ids,
        authorize_api_keys,
        conflict_strategy.as_deref().unwrap_or("skip"),
        &existing_providers.unwrap_or_default(),
        &existing_accounts.unwrap_or_default(),
    )
}

#[tauri::command]
pub fn vault_preview_agy_tools(
    existing_accounts: Option<Vec<ExistingAccountRef>>,
) -> Result<AgyToolsPreviewResult, String> {
    let agy_dir = vault_migration::default_agy_tools_dir();
    vault_migration::preview_agy_tools_at(&agy_dir, &existing_accounts.unwrap_or_default())
}

#[tauri::command]
pub async fn vault_import_agy_tools(
    existing_accounts: Option<Vec<ExistingAccountRef>>,
) -> Result<VaultMigrationReport, String> {
    let before = existing_accounts.unwrap_or_default();
    let preview = vault_migration::preview_agy_tools_at(
        &vault_migration::default_agy_tools_dir(),
        &before,
    )?;
    if !preview.detected {
        return Err("未检测到 ~/.antigravity_tools/accounts.json".to_string());
    }
    let imported = crate::modules::import::import_from_old_tools_logic().await?;
    let mut report = VaultMigrationReport {
        source: "agy_tools".to_string(),
        succeeded: 0,
        existing: 0,
        needs_auth: 0,
        failed: 0,
        imported_accounts: 0,
        imported_providers: 0,
        items: Vec::new(),
        providers: Vec::new(),
    };
    for cand in preview.accounts {
        if cand.status == "duplicate" {
            report.existing += 1;
            report.items.push(MigrationItemResult {
                id: cand.id,
                kind: "account".to_string(),
                platform_id: "antigravity".to_string(),
                name: cand.label,
                status: "existing".to_string(),
                message: "账号库已存在，已跳过重复导入。".to_string(),
            });
            continue;
        }
        let found = imported
            .iter()
            .find(|a| a.email.eq_ignore_ascii_case(&cand.label));
        if let Some(acc) = found {
            if acc.pending_oauth {
                report.needs_auth += 1;
                report.items.push(MigrationItemResult {
                    id: acc.id.clone(),
                    kind: "account".to_string(),
                    platform_id: "antigravity".to_string(),
                    name: acc.email.clone(),
                    status: "needs_auth".to_string(),
                    message: "已建立账号条目，请完成官方 OAuth 重新授权。".to_string(),
                });
            } else {
                report.succeeded += 1;
                report.imported_accounts += 1;
                report.items.push(MigrationItemResult {
                    id: acc.id.clone(),
                    kind: "account".to_string(),
                    platform_id: "antigravity".to_string(),
                    name: acc.email.clone(),
                    status: "succeeded".to_string(),
                    message: "已迁移到账号库。".to_string(),
                });
            }
        } else {
            report.failed += 1;
            report.items.push(MigrationItemResult {
                id: cand.id,
                kind: "account".to_string(),
                platform_id: "antigravity".to_string(),
                name: cand.label,
                status: "failed".to_string(),
                message: "未能成功导入该条目，请检查源文件完整性或改用官方登录。".to_string(),
            });
        }
    }
    Ok(report)
}

#[tauri::command]
pub fn vault_list_custom_providers() -> Result<Vec<CustomProviderRecord>, String> {
    let vault_dir = privacy_vault::app_privacy_dir()?;
    vault_migration::list_custom_providers_at(&vault_dir)
}

#[tauri::command]
pub fn vault_save_custom_provider(
    input: SaveCustomProviderInput,
) -> Result<CustomProviderRecord, String> {
    let vault_dir = privacy_vault::app_privacy_dir()?;
    vault_migration::save_custom_provider_at(&vault_dir, input)
}

#[tauri::command]
pub fn vault_delete_custom_provider(id: String) -> Result<bool, String> {
    let vault_dir = privacy_vault::app_privacy_dir()?;
    vault_migration::delete_custom_provider_at(&vault_dir, &id)
}

#[tauri::command]
pub fn vault_set_active_custom_provider(
    platform_id: String,
    id: String,
) -> Result<Vec<CustomProviderRecord>, String> {
    let vault_dir = privacy_vault::app_privacy_dir()?;
    vault_migration::set_active_custom_provider_at(&vault_dir, &platform_id, &id)
}
