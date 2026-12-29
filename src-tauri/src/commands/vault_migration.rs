//! Tauri commands for privacy-safe local tool discovery, unified read-only account extraction,
//! CC Switch / agy-tools migration, and DPAPI-backed custom model provider storage.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;

use crate::models::{codex::CodexTokens, TokenData};
use crate::modules::{account, claude_account, codex_account, privacy_vault, provider_current_state};
use crate::modules::vault_migration::{
    self, AgyToolsPreviewResult, CcSwitchPreviewResult, CustomProviderRecord,
    DiscoveredToolSource, ExistingAccountRef, ExistingProviderRef, MigrationItemResult,
    SaveCustomProviderInput, UnifiedScanResult, VaultMigrationReport,
};

fn non_empty_opt(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn build_claude_model_catalog(default_model: &str, mapping: &BTreeMap<String, String>) -> Option<Vec<String>> {
    let mut seen = HashSet::new();
    let mut catalog = Vec::new();
    for m in std::iter::once(default_model).chain(mapping.values().map(String::as_str)) {
        let trimmed = m.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_ascii_lowercase()) {
            catalog.push(trimmed.to_string());
        }
    }
    if catalog.is_empty() {
        None
    } else {
        Some(catalog)
    }
}

fn build_claude_extra_env_from_mapping(
    default_model: &str,
    mapping: &BTreeMap<String, String>,
    base_extra: &BTreeMap<String, String>,
) -> Option<BTreeMap<String, String>> {
    let mut env = base_extra.clone();
    let dm = default_model.trim();
    if !dm.is_empty() {
        env.entry("ANTHROPIC_MODEL".to_string()).or_insert_with(|| dm.to_string());
    }
    for (alias, env_key) in [
        ("haiku", "ANTHROPIC_DEFAULT_HAIKU_MODEL"),
        ("sonnet", "ANTHROPIC_DEFAULT_SONNET_MODEL"),
        ("opus", "ANTHROPIC_DEFAULT_OPUS_MODEL"),
        ("fast", "ANTHROPIC_SMALL_FAST_MODEL"),
    ] {
        if let Some(val) = mapping.get(alias).map(String::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            env.entry(env_key.to_string()).or_insert_with(|| val.to_string());
        }
    }
    if env.is_empty() {
        None
    } else {
        Some(env)
    }
}

fn is_duplicate_existing_account(
    existing_accounts: &[ExistingAccountRef],
    platform_id: &str,
    cc_id: &str,
    name: &str,
) -> bool {
    let cc_ref_id = format!("cc_switch_{cc_id}");
    let target_name = name.trim();
    existing_accounts.iter().any(|a| {
        if !a.platform_id.eq_ignore_ascii_case(platform_id) {
            return false;
        }
        if a.id.eq_ignore_ascii_case(&cc_ref_id) {
            return true;
        }
        a.label
            .as_deref()
            .map(|l| l.trim().eq_ignore_ascii_case(target_name))
            .unwrap_or(false)
            || a.email
                .as_deref()
                .map(|e| e.trim().eq_ignore_ascii_case(target_name))
                .unwrap_or(false)
    })
}

#[tauri::command]
pub fn vault_discover_local_tools(platform_filter: Option<String>) -> Vec<DiscoveredToolSource> {
    vault_migration::discover_local_tools_filtered(platform_filter.as_deref())
}

#[tauri::command]
pub async fn vault_scan_extractable_accounts(
    platform_filter: Option<String>,
    existing_accounts: Option<Vec<ExistingAccountRef>>,
    existing_providers: Option<Vec<ExistingProviderRef>>,
) -> Result<UnifiedScanResult, String> {
    let vault_dir = privacy_vault::app_privacy_dir()?;
    let accts = existing_accounts.unwrap_or_default();
    let provs = existing_providers.unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || {
        vault_migration::scan_extractable_accounts(
            platform_filter.as_deref(),
            &accts,
            &provs,
            &vault_dir,
        )
    })
    .await
    .map_err(|e| format!("扫描本地账号任务异常: {e}"))
}

#[tauri::command]
pub async fn vault_import_codebuddy_extension(region: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        vault_migration::import_codebuddy_from_extension_or_cli(&region)
    })
    .await
    .map_err(|e| format!("导入 CodeBuddy 扩展/CLI 任务异常: {e}"))?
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
pub async fn vault_import_cc_switch(
    app: tauri::AppHandle,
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
    let strategy = conflict_strategy.unwrap_or_else(|| "skip".to_string());
    let existing_provs = existing_providers.unwrap_or_default();
    let existing_accts = existing_accounts.unwrap_or_default();

    let report = tauri::async_runtime::spawn_blocking(move || -> Result<VaultMigrationReport, String> {
        let selected_prov_set: HashSet<&str> =
            selected_provider_ids.iter().map(String::as_str).collect();
        let (payloads, _) =
            vault_migration::load_cc_switch_provider_payloads(custom_path.as_deref(), &cc_dir)?;

        let mut report = VaultMigrationReport {
            source: "cc_switch".to_string(),
            succeeded: 0,
            existing: 0,
            needs_auth: 0,
            failed: 0,
            imported_accounts: 0,
            imported_providers: 0,
            items: Vec::new(),
            providers: Vec::new(),
        };

        let mut fallback_provider_ids: Vec<String> = Vec::new();
        let mut handled_ids: HashSet<String> = HashSet::new();

        for payload in payloads {
            if !selected_prov_set.contains(payload.id.as_str()) {
                continue;
            }
            let raw_key = payload
                .api_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let can_import_as_account = authorize_api_keys
                && raw_key.is_some()
                && matches!(payload.platform_id.as_str(), "claude_manager" | "codex");

            if !can_import_as_account {
                fallback_provider_ids.push(payload.id.clone());
                continue;
            }
            handled_ids.insert(payload.id.clone());

            let raw_key = raw_key.unwrap();
            if strategy != "keep_both"
                && is_duplicate_existing_account(
                    &existing_accts,
                    &payload.platform_id,
                    &payload.id,
                    &payload.name,
                )
            {
                report.existing += 1;
                report.items.push(MigrationItemResult {
                    id: payload.id,
                    kind: "account".to_string(),
                    platform_id: payload.platform_id,
                    name: payload.name,
                    status: "existing".to_string(),
                    message: "账号库中已存在同名账号，已幂等跳过。".to_string(),
                });
                continue;
            }

            if payload.platform_id == "claude_manager" {
                let api_model_catalog =
                    build_claude_model_catalog(&payload.default_model, &payload.model_mapping);
                let api_extra_env = build_claude_extra_env_from_mapping(
                    &payload.default_model,
                    &payload.model_mapping,
                    &payload.extra_env,
                );
                match claude_account::import_api_key(
                    raw_key,
                    Some(&payload.name),
                    claude_account::ClaudeApiKeyProviderConfig {
                        api_base_url: non_empty_opt(&payload.base_url),
                        api_provider_id: Some(format!("cc_switch_{}", payload.id)),
                        api_provider_name: Some(payload.name.clone()),
                        api_provider_source_tag: Some("cc_switch".to_string()),
                        api_provider_website: payload.website_url.clone(),
                        api_provider_api_key_url: None,
                        api_key_field: payload.api_key_field.clone(),
                        api_model_catalog,
                        api_extra_env,
                    },
                ) {
                    Ok(acc) => {
                        report.succeeded += 1;
                        report.imported_accounts += 1;
                        report.items.push(MigrationItemResult {
                            id: acc.id,
                            kind: "account".to_string(),
                            platform_id: "claude_manager".to_string(),
                            name: payload.name,
                            status: "succeeded".to_string(),
                            message: "已导入到 Claude 账号列表（可直接切换生效，未自动激活）。"
                                .to_string(),
                        });
                    }
                    Err(e) => {
                        report.failed += 1;
                        report.items.push(MigrationItemResult {
                            id: payload.id,
                            kind: "account".to_string(),
                            platform_id: "claude_manager".to_string(),
                            name: payload.name,
                            status: "failed".to_string(),
                            message: e,
                        });
                    }
                }
            } else {
                let model_catalog = if payload.default_model.trim().is_empty() {
                    Vec::new()
                } else {
                    vec![payload.default_model.trim().to_string()]
                };
                match codex_account::upsert_api_key_account(
                    raw_key.to_string(),
                    non_empty_opt(&payload.base_url),
                    None,
                    Some(format!("cc_switch_{}", payload.id)),
                    Some(payload.name.clone()),
                    model_catalog,
                    None,
                    payload.wire_api.clone(),
                    false,
                    false,
                    HashMap::new(),
                    None,
                    Some(payload.name.clone()),
                    None,
                    None,
                    None,
                    None,
                ) {
                    Ok(acc) => {
                        report.succeeded += 1;
                        report.imported_accounts += 1;
                        report.items.push(MigrationItemResult {
                            id: acc.id,
                            kind: "account".to_string(),
                            platform_id: "codex".to_string(),
                            name: payload.name,
                            status: "succeeded".to_string(),
                            message: "已导入到 Codex 账号列表（可直接切换生效，未自动激活）。"
                                .to_string(),
                        });
                    }
                    Err(e) => {
                        report.failed += 1;
                        report.items.push(MigrationItemResult {
                            id: payload.id,
                            kind: "account".to_string(),
                            platform_id: "codex".to_string(),
                            name: payload.name,
                            status: "failed".to_string(),
                            message: e,
                        });
                    }
                }
            }
        }

        // Handle real OAuth accounts from CC Switch (`codex_oauth_auth.json`, `agy_accounts.json`, inline `auth.tokens`)
        let selected_acct_set: HashSet<&str> =
            selected_account_ids.iter().map(String::as_str).collect();
        let mut fallback_account_ids: Vec<String> = Vec::new();
        let mut handled_acct_ids: HashSet<String> = HashSet::new();

        if !selected_acct_set.is_empty() {
            let oauth_accounts =
                vault_migration::load_cc_switch_oauth_accounts(custom_path.as_deref(), &cc_dir)?;
            for oauth_acct in oauth_accounts {
                if !selected_acct_set.contains(oauth_acct.id.as_str()) {
                    continue;
                }
                handled_acct_ids.insert(oauth_acct.id.clone());

                let lower_email = oauth_acct.email.trim().to_ascii_lowercase();
                let dup = existing_accts.iter().any(|a| {
                    a.platform_id.eq_ignore_ascii_case(&oauth_acct.platform_id)
                        && (a
                            .email
                            .as_deref()
                            .map(|e| e.trim().to_ascii_lowercase() == lower_email)
                            .unwrap_or(false)
                            || a.label
                                .as_deref()
                                .map(|l| l.trim().to_ascii_lowercase() == lower_email)
                                .unwrap_or(false))
                });
                if strategy != "keep_both" && dup {
                    report.existing += 1;
                    report.items.push(MigrationItemResult {
                        id: oauth_acct.id,
                        kind: "account".to_string(),
                        platform_id: oauth_acct.platform_id,
                        name: oauth_acct.email,
                        status: "existing".to_string(),
                        message: "账号库中已存在同平台同邮箱账号，已幂等跳过。".to_string(),
                    });
                    continue;
                }

                if oauth_acct.platform_id == "codex" {
                    let has_usable = oauth_acct.id_token.is_some()
                        && (oauth_acct.access_token.is_some() || oauth_acct.refresh_token.is_some());
                    if has_usable {
                        let tokens = CodexTokens {
                            id_token: oauth_acct.id_token.unwrap_or_default(),
                            access_token: oauth_acct.access_token.unwrap_or_default(),
                            refresh_token: oauth_acct.refresh_token,
                        };
                        match codex_account::upsert_account(tokens) {
                            Ok(acc) => {
                                report.succeeded += 1;
                                report.imported_accounts += 1;
                                report.items.push(MigrationItemResult {
                                    id: acc.id,
                                    kind: "account".to_string(),
                                    platform_id: "codex".to_string(),
                                    name: oauth_acct.email,
                                    status: "succeeded".to_string(),
                                    message: "已从 CC Switch 导入到 Codex 账号列表（未自动激活）。"
                                        .to_string(),
                                });
                            }
                            Err(e) => {
                                report.failed += 1;
                                report.items.push(MigrationItemResult {
                                    id: oauth_acct.id,
                                    kind: "account".to_string(),
                                    platform_id: "codex".to_string(),
                                    name: oauth_acct.email,
                                    status: "failed".to_string(),
                                    message: e,
                                });
                            }
                        }
                    } else {
                        report.needs_auth += 1;
                        report.items.push(MigrationItemResult {
                            id: oauth_acct.id,
                            kind: "account".to_string(),
                            platform_id: "codex".to_string(),
                            name: oauth_acct.email,
                            status: "needs_auth".to_string(),
                            message: "缺少有效 OAuth 令牌，请通过官方 OAuth 重新授权。".to_string(),
                        });
                    }
                } else if oauth_acct.platform_id == "antigravity" {
                    if let (Some(rt), false) = (oauth_acct.refresh_token, oauth_acct.requires_reauth) {
                        let token_data = TokenData::new(
                            oauth_acct.access_token.unwrap_or_default(),
                            rt,
                            oauth_acct.expires_in.unwrap_or(3600),
                            Some(oauth_acct.email.clone()),
                            oauth_acct.project_id.clone(),
                            None,
                        );
                        match account::upsert_account(
                            oauth_acct.email.clone(),
                            oauth_acct.name.clone(),
                            token_data,
                        ) {
                            Ok(acc) => {
                                report.succeeded += 1;
                                report.imported_accounts += 1;
                                report.items.push(MigrationItemResult {
                                    id: acc.id,
                                    kind: "account".to_string(),
                                    platform_id: "antigravity".to_string(),
                                    name: oauth_acct.email,
                                    status: "succeeded".to_string(),
                                    message: "已从 CC Switch 导入到 Antigravity 账号列表（未自动激活）。"
                                        .to_string(),
                                });
                            }
                            Err(e) => {
                                report.failed += 1;
                                report.items.push(MigrationItemResult {
                                    id: oauth_acct.id,
                                    kind: "account".to_string(),
                                    platform_id: "antigravity".to_string(),
                                    name: oauth_acct.email,
                                    status: "failed".to_string(),
                                    message: e,
                                });
                            }
                        }
                    } else {
                        report.needs_auth += 1;
                        report.items.push(MigrationItemResult {
                            id: oauth_acct.id,
                            kind: "account".to_string(),
                            platform_id: "antigravity".to_string(),
                            name: oauth_acct.email,
                            status: "needs_auth".to_string(),
                            message: "缺少有效 OAuth 令牌，请通过官方 OAuth 重新授权。".to_string(),
                        });
                    }
                } else {
                    fallback_account_ids.push(oauth_acct.id);
                }
            }
            for aid in &selected_account_ids {
                if !handled_acct_ids.contains(aid) && !fallback_account_ids.contains(aid) {
                    fallback_account_ids.push(aid.clone());
                }
            }
        }

        // Preserve any unrecognized IDs for fallback handling as well
        for pid in &selected_provider_ids {
            if !handled_ids.contains(pid) && !fallback_provider_ids.contains(pid) {
                fallback_provider_ids.push(pid.clone());
            }
        }

        if !fallback_provider_ids.is_empty() || !fallback_account_ids.is_empty() {
            let sub = vault_migration::import_cc_switch_at(
                custom_path.as_deref(),
                &cc_dir,
                &vault_dir,
                &fallback_provider_ids,
                &fallback_account_ids,
                authorize_api_keys,
                &strategy,
                &existing_provs,
                &existing_accts,
            )?;
            report.succeeded += sub.succeeded;
            report.existing += sub.existing;
            report.needs_auth += sub.needs_auth;
            report.failed += sub.failed;
            report.imported_accounts += sub.imported_accounts;
            report.imported_providers += sub.imported_providers;
            report.items.extend(sub.items);
            report.providers = sub.providers;
        } else {
            report.providers = vault_migration::list_custom_providers_at(&vault_dir)?;
        }

        Ok(report)
    })
    .await
    .map_err(|e| format!("导入 CC Switch 任务异常: {e}"))??;

    if report.imported_accounts > 0 {
        let _ = crate::modules::tray::update_tray_menu(&app);
    }
    Ok(report)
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
    selected_account_ids: Option<Vec<String>>,
) -> Result<VaultMigrationReport, String> {
    let before = existing_accounts.unwrap_or_default();
    let preview = vault_migration::preview_agy_tools_at(
        &vault_migration::default_agy_tools_dir(),
        &before,
    )?;
    if !preview.detected {
        return Err("未检测到 ~/.antigravity_tools/accounts.json".to_string());
    }
    let filter_set: Option<HashSet<String>> = selected_account_ids
        .map(|ids| ids.into_iter().filter(|s| !s.trim().is_empty()).collect());
    let imported =
        crate::modules::import::import_from_old_tools_filtered(filter_set.as_ref()).await?;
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
        if let Some(allowed) = filter_set.as_ref() {
            if !allowed.contains(&cand.id) {
                continue;
            }
        }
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
pub async fn vault_set_active_custom_provider(
    app: tauri::AppHandle,
    platform_id: String,
    id: String,
) -> Result<Vec<CustomProviderRecord>, String> {
    let vault_dir = privacy_vault::app_privacy_dir()?;
    let entry = vault_migration::read_custom_provider_secret_at(&vault_dir, &id)?
        .ok_or_else(|| "未找到对应的自定义供应商记录。".to_string())?;
    let (rec, secret_opt) = entry;

    if platform_id == "claude_manager" {
        let raw_key = secret_opt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                "该供应商尚未保存 API Key，请先点击「编辑」填写 API Key 后再启用切换。".to_string()
            })?
            .to_string();
        let rec_clone = rec.clone();
        tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
            let api_model_catalog =
                build_claude_model_catalog(&rec_clone.default_model, &rec_clone.model_mapping);
            let api_extra_env = build_claude_extra_env_from_mapping(
                &rec_clone.default_model,
                &rec_clone.model_mapping,
                &BTreeMap::new(),
            );
            let account = claude_account::import_api_key(
                &raw_key,
                Some(&rec_clone.name),
                claude_account::ClaudeApiKeyProviderConfig {
                    api_base_url: non_empty_opt(&rec_clone.base_url),
                    api_provider_id: Some(rec_clone.id.clone()),
                    api_provider_name: Some(rec_clone.name.clone()),
                    api_provider_source_tag: Some(rec_clone.source.clone()),
                    api_provider_website: rec_clone.website_url.clone(),
                    api_provider_api_key_url: None,
                    api_key_field: None,
                    api_model_catalog,
                    api_extra_env,
                },
            )?;
            claude_account::inject_to_claude(&account.id)?;
            provider_current_state::record_switch_time(
                "Claude",
                &account.id,
                claude_account::touch_last_used,
            );
            provider_current_state::set_current_account_id(
                "claude_code_account",
                Some(account.id.as_str()),
            )?;
            Ok(())
        })
        .await
        .map_err(|e| format!("启用 Claude 供应商任务异常: {e}"))??;
    } else if platform_id == "codex" {
        let raw_key = secret_opt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                "该供应商尚未保存 API Key，请先点击「编辑」填写 API Key 后再启用切换。".to_string()
            })?
            .to_string();
        let rec_clone = rec.clone();
        let account = tauri::async_runtime::spawn_blocking(move || {
            let model_catalog = if rec_clone.default_model.trim().is_empty() {
                Vec::new()
            } else {
                vec![rec_clone.default_model.trim().to_string()]
            };
            codex_account::upsert_api_key_account(
                raw_key,
                non_empty_opt(&rec_clone.base_url),
                None,
                Some(rec_clone.id.clone()),
                Some(rec_clone.name.clone()),
                model_catalog,
                None,
                None,
                false,
                false,
                HashMap::new(),
                None,
                Some(rec_clone.name.clone()),
                None,
                None,
                None,
                None,
            )
        })
        .await
        .map_err(|e| format!("保存 Codex 供应商账号任务异常: {e}"))??;
        codex_account::switch_account_managed(&account.id).await?;
    }

    let updated = vault_migration::set_active_custom_provider_at(&vault_dir, &platform_id, &id)?;
    let _ = crate::modules::tray::update_tray_menu(&app);
    Ok(updated)
}
