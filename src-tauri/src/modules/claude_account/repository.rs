//! Claude 账号仓储。列表仅读快照，单账号维护才允许安排格式轮换。
//! 账号文件、索引和异步授权更新使用相同的写锁及原子文件操作。
use super::identity::{desktop_accounts_same_identity, merge_desktop_account_fields};
use super::list::list_accounts_at;
use super::{
    get_data_dir, normalize_non_empty, now_ts, remove_path_if_exists, repair_desktop_profile_dir,
    slim_claude_account_snapshots, ACCOUNTS_DIR, ACCOUNTS_INDEX_FILE,
};
use crate::models::claude::{ClaudeAccount, ClaudeAccountIndex, ClaudeAuthMode};
use crate::modules::{account, logger};
use std::{fs, path::PathBuf, sync::Mutex};

pub(super) static CLAUDE_ACCOUNT_INDEX_LOCK: std::sync::LazyLock<Mutex<()>> =
    std::sync::LazyLock::new(|| Mutex::new(()));

// 列表和读写路径共用相同的单文件名约束，先校验再创建目录。
pub(super) fn valid_account_id(id: &str) -> bool {
    !id.is_empty() && !id.contains(['/', '\\', ':', '\0']) && !matches!(id, "." | "..")
}

fn get_accounts_dir() -> Result<PathBuf, String> {
    let dir = get_data_dir()?.join(ACCOUNTS_DIR);
    fs::create_dir_all(&dir).map_err(|e| format!("创建 Claude 账号目录失败: {}", e))?;
    Ok(dir)
}

fn get_accounts_index_path() -> Result<PathBuf, String> {
    Ok(get_data_dir()?.join(ACCOUNTS_INDEX_FILE))
}

pub fn accounts_index_path_string() -> Result<String, String> {
    Ok(
        crate::modules::provider_account_index::storage_path::<ClaudeAccountIndex>(
            &get_accounts_index_path()?,
        )?
        .to_string_lossy()
        .into_owned(),
    )
}

pub(super) fn account_file_path(account_id: &str) -> Result<PathBuf, String> {
    if !valid_account_id(account_id) {
        return Err("Claude 账号标识无效".to_string());
    }
    Ok(get_accounts_dir()?.join(format!("{}.json", account_id)))
}

pub(super) fn load_index() -> Result<ClaudeAccountIndex, String> {
    crate::modules::provider_account_index::checked(
        &get_accounts_index_path()?,
        crate::modules::provider_index_maintenance::schedule,
        |_| None,
        |_| false,
    )
}

pub(super) fn save_index(index: &ClaudeAccountIndex) -> Result<(), String> {
    crate::modules::provider_account_index::save(&get_accounts_index_path()?, index)
}

fn write_account_file(account: &ClaudeAccount) -> Result<(), String> {
    let path = account_file_path(&account.id)?;
    crate::modules::secure_account_storage::write_account_preserving_switch_time(
        &path, "claude", account,
    )
}

pub(super) fn migrate_legacy_apikey_fun_urls(account: &mut ClaudeAccount) -> bool {
    let mut changed = false;
    if let Some(next) = account
        .api_base_url
        .as_deref()
        .and_then(crate::modules::apikey_fun_links::normalize_legacy_apikey_fun_url)
    {
        account.api_base_url = Some(next);
        changed = true;
    }
    for value in [
        &mut account.api_provider_website,
        &mut account.api_provider_api_key_url,
    ] {
        let Some(current) = value.as_deref() else {
            continue;
        };
        let Some(next) = crate::modules::apikey_fun_links::normalize_legacy_website(current) else {
            continue;
        };
        if next != current {
            *value = Some(next);
            changed = true;
        }
    }
    changed
}

pub fn sync_sponsor_base_urls(
    rules: &[crate::modules::sponsor_route_sync::SponsorRouteRule],
) -> Result<usize, String> {
    let accounts = list_accounts_checked()?;
    let mut changed = 0;
    for mut account in accounts {
        let Some(next) = crate::modules::sponsor_route_sync::resolve_sponsor_base_url(
            account.api_base_url.as_deref(),
            rules,
        ) else {
            continue;
        };
        account.api_base_url = Some(next);
        write_account_file(&account)?;
        changed += 1;
    }
    Ok(changed)
}

pub fn load_account(account_id: &str) -> Option<ClaudeAccount> {
    let path = account_file_path(account_id).ok()?;
    if !path.exists() {
        return None;
    }
    let content = fs::read_to_string(&path).ok()?;
    match crate::modules::secure_account_storage::deserialize_account_file::<ClaudeAccount>(
        &path, &content,
    ) {
        Ok((mut account, needs_rotation)) => {
            if account.id != account_id {
                return None;
            }
            let migrated_apikey_fun = migrate_legacy_apikey_fun_urls(&mut account);
            if needs_rotation || migrated_apikey_fun {
                let account_for_rewrite = account.clone();
                crate::modules::deferred_account_rewrite::schedule_account_rewrite_if_unchanged(
                    "claude",
                    account_for_rewrite.id.clone(),
                    path.clone(),
                    content.as_bytes(),
                    move || {
                        crate::modules::secure_account_storage::serialize_account_file(
                            "claude",
                            &account_for_rewrite,
                        )
                    },
                );
            }
            Some(account)
        }
        Err(_) => None,
    }
}

pub fn touch_last_used(account_id: &str) -> Result<(), String> {
    let mut account =
        load_account(account_id).ok_or_else(|| format!("Account not found: {}", account_id))?;
    account.last_switched_at = Some(now_ts());
    save_account_and_index(account)?;
    Ok(())
}

pub fn list_accounts() -> Vec<ClaudeAccount> {
    list_accounts_checked().unwrap_or_default()
}

fn remove_desktop_snapshot_if_unused(snapshot: Option<&str>, keep_snapshot: Option<&str>) {
    let Some(snapshot) = snapshot.and_then(|value| normalize_non_empty(Some(value))) else {
        return;
    };
    if keep_snapshot
        .and_then(|value| normalize_non_empty(Some(value)))
        .map(|keep| keep == snapshot)
        .unwrap_or(false)
    {
        return;
    }
    let snapshot_path = PathBuf::from(snapshot);
    if snapshot_path.exists() {
        if let Err(error) = remove_path_if_exists(&snapshot_path) {
            logger::log_warn(&format!(
                "[Claude] 删除重复账号快照失败: path={}, error={}",
                snapshot_path.display(),
                error
            ));
        }
    }
}

fn find_existing_desktop_account(incoming: &ClaudeAccount) -> Option<ClaudeAccount> {
    let index = load_index().ok()?;
    index
        .accounts
        .into_iter()
        .filter(|summary| summary.id != incoming.id)
        .filter_map(|summary| load_account(&summary.id))
        .find(|account| desktop_accounts_same_identity(account, incoming))
}

pub(super) fn save_desktop_account_with_dedupe(
    incoming: ClaudeAccount,
) -> Result<ClaudeAccount, String> {
    let old_snapshot = incoming.desktop_profile_dir.clone();
    let Some(existing) = find_existing_desktop_account(&incoming) else {
        return save_account_and_index(incoming);
    };
    let existing_snapshot = existing.desktop_profile_dir.clone();
    let merged = merge_desktop_account_fields(&existing, &incoming);
    let saved = save_account_and_index(merged)?;
    remove_desktop_snapshot_if_unused(
        existing_snapshot.as_deref(),
        saved.desktop_profile_dir.as_deref(),
    );
    if saved.desktop_profile_dir.as_deref() != old_snapshot.as_deref() {
        remove_desktop_snapshot_if_unused(
            old_snapshot.as_deref(),
            saved.desktop_profile_dir.as_deref(),
        );
    }
    Ok(saved)
}

pub fn list_accounts_checked() -> Result<Vec<ClaudeAccount>, String> {
    list_accounts_at(&account::data_dir_for_read()?)
}

pub(super) fn save_account_and_index(mut account: ClaudeAccount) -> Result<ClaudeAccount, String> {
    if account.auth_mode == ClaudeAuthMode::DesktopOAuth {
        if let Err(error) = repair_desktop_profile_dir(&mut account) {
            logger::log_warn(&format!(
                "[Claude] 保存前修复 Desktop profile 路径失败: account_id={}, error={}",
                account.id, error
            ));
        }
    }
    let _lock = CLAUDE_ACCOUNT_INDEX_LOCK
        .lock()
        .map_err(|_| "无法获取 Claude 账号锁")?;
    save_account_and_index_locked(account)
}

fn save_account_and_index_locked(mut account: ClaudeAccount) -> Result<ClaudeAccount, String> {
    slim_claude_account_snapshots(&mut account);
    write_account_file(&account)?;
    let mut index = load_index()?;
    index.accounts.retain(|item| item.id != account.id);
    index.accounts.push(account.summary());
    index.accounts.sort_by(|a, b| b.last_used.cmp(&a.last_used));
    save_index(&index)?;
    Ok(account)
}

pub fn remove_account(account_id: &str) -> Result<(), String> {
    remove_accounts(&[account_id.to_string()])
}

pub fn remove_accounts(account_ids: &[String]) -> Result<(), String> {
    let _lock = CLAUDE_ACCOUNT_INDEX_LOCK
        .lock()
        .map_err(|_| "无法获取 Claude 账号锁")?;
    // 整批先校验，不能删到一半才发现后面的 ID 非法。
    if account_ids.iter().any(|id| !valid_account_id(id)) {
        return Err("Claude 账号标识无效".to_string());
    }
    let mut index = load_index()?;
    for account_id in account_ids {
        if let Some(account) = load_account(account_id) {
            if account.auth_mode == ClaudeAuthMode::DesktopOAuth {
                if let Some(snapshot_dir) = account
                    .desktop_profile_dir
                    .as_deref()
                    .and_then(|value| normalize_non_empty(Some(value)))
                {
                    let snapshot_path = PathBuf::from(snapshot_dir);
                    if snapshot_path.exists() {
                        fs::remove_dir_all(&snapshot_path).map_err(|e| {
                            format!(
                                "删除 Claude 快照失败: path={}, error={}",
                                snapshot_path.display(),
                                e
                            )
                        })?;
                    }
                }
            }
            if account.auth_mode == ClaudeAuthMode::DesktopGateway {
                if let Some(profile_dir) = account
                    .desktop_gateway_profile_dir
                    .as_deref()
                    .and_then(|value| normalize_non_empty(Some(value)))
                {
                    let profile_path = PathBuf::from(profile_dir);
                    if profile_path.exists() {
                        fs::remove_dir_all(&profile_path).map_err(|e| {
                            format!(
                                "删除 Claude Gateway profile 失败: path={}, error={}",
                                profile_path.display(),
                                e
                            )
                        })?;
                    }
                }
            }
        }
        let path = account_file_path(account_id)?;
        // Must share the atomic_write path lock with deferred CAS rewrites so a
        // concurrent migration cannot resurrect the deleted account file.
        crate::modules::atomic_write::remove_file_locked(&path)
            .map_err(|e| format!("删除 Claude 账号失败: path={}, error={}", path.display(), e))?;
    }
    index
        .accounts
        .retain(|item| !account_ids.iter().any(|id| id == &item.id));
    save_index(&index)?;
    for platform in ["claude_desktop_account", "claude_code_account"] {
        let _ = crate::modules::provider_current_state::resolve_existing_current_account_id(
            platform,
            index.accounts.iter().map(|item| item.id.as_str()),
        );
    }
    Ok(())
}

// 标签、方案和备注都在锁内重新读取，避免旧的编辑视图覆盖刚更新的授权。
fn edit_account(id: &str, edit: impl FnOnce(&mut ClaudeAccount)) -> Result<ClaudeAccount, String> {
    let _lock = CLAUDE_ACCOUNT_INDEX_LOCK
        .lock()
        .map_err(|_| "无法获取 Claude 账号锁")?;
    let mut account = load_account(id).ok_or_else(|| "Claude 账号不存在".to_string())?;
    edit(&mut account);
    save_account_and_index_locked(account)
}

pub fn update_account_tags(account_id: &str, tags: Vec<String>) -> Result<ClaudeAccount, String> {
    edit_account(account_id, |account| {
        account.tags = Some(
            tags.into_iter()
                .map(|tag| tag.trim().to_owned())
                .filter(|tag| !tag.is_empty())
                .collect(),
        );
    })
}

pub fn update_account_plan(
    account_id: &str,
    plan_type: Option<&str>,
) -> Result<ClaudeAccount, String> {
    edit_account(account_id, |account| {
        account.plan_type = normalize_non_empty(plan_type)
    })
}

pub fn update_account_note(account_id: &str, note: Option<&str>) -> Result<ClaudeAccount, String> {
    edit_account(account_id, |account| {
        account.account_note = normalize_non_empty(note)
    })
}

#[test]
fn claude_invalid_ids_are_rejected_before_storage_access() {
    for id in [
        "",
        ".",
        "..",
        "nested/name",
        r"nested\name",
        "c:file",
        "a\0b",
    ] {
        assert!(!valid_account_id(id));
        assert!(account_file_path(id).is_err());
    }
    assert!(valid_account_id("normal@example.test"));
}
