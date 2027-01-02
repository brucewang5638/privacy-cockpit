//! Desktop 授权快照的导入与备份。只复制约定范围，校验登录状态后才写入账号库。
//! 切换时的目标目录恢复、进程启停和网络资料解析仍由各自模块负责。
use super::desktop_local_profile::apply_desktop_local_profile;
use super::desktop_web_profile::{
    apply_desktop_web_profile, desktop_account_has_real_profile_data,
    desktop_web_profile_error_message,
};
use super::{
    copy_path_overwrite, desktop_profile_has_valid_cookies, desktop_profile_metadata,
    ensure_desktop_profile_logged_in, ensure_desktop_profile_ready_for_backup,
    find_locked_desktop_profile_path, generate_random_url_token, get_desktop_profiles_dir,
    normalize_non_empty, now_ts_ms, probe_desktop_web_profile, read_string_path,
    remove_path_if_exists, save_account_and_index, ClaudeAccount, ClaudeAuthMode,
    ClaudeDesktopProfileMetadata, CLAUDE_DESKTOP_PROFILE_ITEMS,
};
use crate::modules::logger;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

fn desktop_account_display_name(account_name: Option<&str>) -> String {
    if let Some(name) = normalize_non_empty(account_name) {
        return name;
    }
    format!("Claude {}", chrono::Utc::now().format("%Y-%m-%d %H:%M"))
}

fn build_desktop_account_id(label: &str) -> String {
    let random = generate_random_url_token(18);
    format!(
        "claude_desktop_{:x}",
        md5::compute(format!("{}:{}:{}", label, now_ts_ms(), random).as_bytes())
    )
}

fn desktop_profile_metadata_json(
    metadata: &ClaudeDesktopProfileMetadata,
    snapshot_dir: &Path,
    imported_at: i64,
) -> Value {
    json!({
        "snapshotDir": snapshot_dir.to_string_lossy().to_string(),
        "importedAt": imported_at,
        "source": metadata.source.clone(),
        "profileSnapshot": true,
        "hasSessionKey": metadata.has_session_key,
        "hasLastActiveOrg": metadata.has_last_active_org,
        "lastActiveOrg": metadata.last_active_org.clone(),
        "sessionExpiresAt": metadata.session_expires_at,
        "cookieNames": metadata.cookie_names.clone(),
        "webProfileFetchedAt": metadata.web_profile.as_ref().and_then(|profile| read_string_path(profile, &["fetchedAt"])),
        "webProfileErrors": metadata.web_profile.as_ref().and_then(|profile| profile.get("errors")).cloned(),
    })
}

pub(super) fn copy_desktop_profile_snapshot(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("创建 Claude 快照目录失败: {}", e))?;
    for item in CLAUDE_DESKTOP_PROFILE_ITEMS {
        let source = src.join(item);
        if !source.exists() {
            continue;
        }
        copy_path_overwrite(&source, &dst.join(item))?;
    }
    Ok(())
}

pub(super) fn desktop_profile_has_snapshot_items(target_dir: &Path) -> Result<bool, String> {
    for item in CLAUDE_DESKTOP_PROFILE_ITEMS {
        let path = target_dir.join(item);
        if path
            .try_exists()
            .map_err(|error| format!("检查 Claude 登录态文件失败({}): {error}", path.display()))?
        {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn backup_current_desktop_profile(target_dir: &Path) -> Result<Option<PathBuf>, String> {
    if !desktop_profile_has_snapshot_items(target_dir)? {
        return Ok(None);
    }
    ensure_desktop_profile_ready_for_backup(target_dir)?;
    let backup_dir = crate::modules::backup_storage::behavior_backup_dir(
        "claude",
        &crate::modules::backup_storage::scope_for_path(target_dir),
        &format!("{}", now_ts_ms()),
    )?;
    if let Err(error) = copy_desktop_profile_snapshot(target_dir, &backup_dir) {
        // 备份期间被重新抢占（Claude 启动、进程退出竞态）时同样给出可读原因，而不是底层 os error。
        if let Some((path, locked_error)) = find_locked_desktop_profile_path(target_dir) {
            return Err(format!(
                "Claude 仍在运行或登录态文件被占用，无法备份当前账号，请完全退出 Claude Desktop 后重试: file={}, error={}, copy_error={}",
                path.display(),
                locked_error,
                error
            ));
        }
        return Err(error);
    }
    let _ = crate::modules::backup_storage::prune_behavior_backups(
        "claude",
        &crate::modules::backup_storage::scope_for_path(target_dir),
    );
    Ok(Some(backup_dir))
}

pub(super) fn import_desktop_profile_snapshot(
    source_dir: &Path,
    account_name: Option<&str>,
    source: &str,
) -> Result<ClaudeAccount, String> {
    ensure_desktop_profile_logged_in(source_dir)?;
    let label = desktop_account_display_name(account_name);
    let id = build_desktop_account_id(&label);
    let snapshot_dir = get_desktop_profiles_dir()?.join(&id);
    let metadata = desktop_profile_metadata(source_dir, source)?;
    remove_path_if_exists(&snapshot_dir)?;
    copy_desktop_profile_snapshot(source_dir, &snapshot_dir)?;
    if !desktop_profile_has_valid_cookies(&snapshot_dir) {
        let _ = remove_path_if_exists(&snapshot_dir);
        return Err(format!(
            "Claude profile 快照保存失败，未找到有效登录态: {}",
            snapshot_dir.display()
        ));
    }

    let now = now_ts_ms();
    let desktop_profile = desktop_profile_metadata_json(&metadata, &snapshot_dir, now);
    let mut account = ClaudeAccount {
        last_switched_at: None,
        id: id.clone(),
        email: label,
        auth_mode: ClaudeAuthMode::DesktopOAuth,
        account_uuid: None,
        organization_uuid: metadata.last_active_org.clone(),
        organization_name: None,
        plan_type: None,
        avatar_url: None,
        profile_updated_at: None,
        quota: None,
        quota_error: None,
        usage_updated_at: None,
        usage_last_attempt_at: None,
        status: None,
        status_reason: None,
        api_key: None,
        api_base_url: None,
        api_provider_id: None,
        api_provider_name: None,
        api_provider_source_tag: None,
        api_provider_website: None,
        api_provider_api_key_url: None,
        api_key_field: None,
        api_model_catalog: None,
        api_extra_env: None,
        desktop_gateway_auth_scheme: None,
        desktop_gateway_credential_kind: None,
        desktop_gateway_config_id: None,
        desktop_gateway_profile_dir: None,
        desktop_gateway_models: None,
        desktop_gateway_connection_mode: None,
        desktop_gateway_upstream_models: None,
        desktop_gateway_model_mappings: None,
        desktop_profile_dir: Some(snapshot_dir.to_string_lossy().to_string()),
        desktop_profile_imported_at: Some(now),
        claude_credentials_raw: Some(json!({
            "authMode": "desktop_oauth",
            "profileSnapshot": true,
            "source": metadata.source,
        })),
        claude_config_raw: Some(json!({
            "desktopProfile": desktop_profile
        })),
        claude_usage_raw: None,
        tags: None,
        account_note: None,
        created_at: now,
        last_used: now,
    };
    let local_profile_applied = apply_desktop_local_profile(&mut account, &snapshot_dir);
    let mut profile_error = None;
    let web_profile =
        metadata
            .web_profile
            .clone()
            .or_else(|| match probe_desktop_web_profile(&snapshot_dir) {
                Ok(profile) => Some(profile),
                Err(error) => {
                    logger::log_warn(&format!(
                        "[Claude] 导入后自动刷新账号资料失败，已保留本地快照: {}",
                        error
                    ));
                    profile_error = Some(format!("Claude 资料刷新失败: {}", error));
                    None
                }
            });
    if let Some(web_profile) = web_profile.as_ref() {
        if apply_desktop_web_profile(&mut account, web_profile) {
            account.status_reason = None;
        } else {
            account.status_reason =
                if local_profile_applied || desktop_account_has_real_profile_data(&account) {
                    None
                } else {
                    desktop_web_profile_error_message(web_profile)
                        .or_else(|| Some("Claude 资料接口未返回邮箱、头像或套餐字段。".to_string()))
                };
        }
    } else if profile_error.is_some()
        && !local_profile_applied
        && !desktop_account_has_real_profile_data(&account)
    {
        account.status_reason = profile_error;
    }
    save_account_and_index(account)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_desktop_snapshot_only_copies_managed_items() {
        let tmp = tempfile::tempdir().unwrap();
        let source = tmp.path().join("from");
        let target = tmp.path().join("to");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("unrelated.txt"), b"excluded").unwrap();
        assert!(!desktop_profile_has_snapshot_items(&source).unwrap());
        fs::write(source.join("Preferences"), b"test").unwrap();
        assert!(desktop_profile_has_snapshot_items(&source).unwrap());
        copy_desktop_profile_snapshot(&source, &target).unwrap();
        assert_eq!(fs::read(target.join("Preferences")).unwrap(), b"test");
        assert!(!target.join("unrelated.txt").exists());
        assert!(source.join("unrelated.txt").is_file());
    }

    #[test]
    fn claude_desktop_snapshot_empty_source_does_not_create_backup() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(backup_current_desktop_profile(tmp.path())
            .unwrap()
            .is_none());
        assert_eq!(fs::read_dir(tmp.path()).unwrap().count(), 0);
    }
}
