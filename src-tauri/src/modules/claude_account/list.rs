//! 只读账号视图。路径修复和加密轮换留给单账号维护、保存和切换流程。
use super::identity::{
    choose_desktop_duplicate_base, desktop_accounts_same_identity, merge_desktop_account_fields,
};
use super::repository::{migrate_legacy_apikey_fun_urls, valid_account_id};
use super::{
    apply_desktop_local_profile, desktop_account_has_real_profile_data,
    normalize_account_plan_from_snapshots, normalize_cached_desktop_plan_from_raw,
    normalize_cached_desktop_quota_from_raw, slim_claude_account_snapshots, ClaudeAccount,
    ClaudeAccountIndex, ClaudeAuthMode, ACCOUNTS_DIR, ACCOUNTS_INDEX_FILE,
};
use crate::modules::{
    antigravity_account_index_store::IndexRead, provider_account_index, provider_current_state,
    secure_account_storage,
};
use std::path::{Path, PathBuf};

fn load_detail(root: &Path, id: &str) -> Option<ClaudeAccount> {
    if !valid_account_id(id) {
        return None;
    }
    let path = root.join(ACCOUNTS_DIR).join(format!("{id}.json"));
    let mut account: ClaudeAccount =
        secure_account_storage::read_for_account_list(root, &path, id)?;
    if account.id != id {
        return None;
    }
    migrate_legacy_apikey_fun_urls(&mut account);
    normalize_account_plan_from_snapshots(&mut account);
    if account.auth_mode == ClaudeAuthMode::DesktopOAuth
        && !desktop_account_has_real_profile_data(&account)
    {
        if let Some(dir) = account
            .desktop_profile_dir
            .as_deref()
            .map(str::trim)
            .filter(|path| !path.is_empty())
            .map(PathBuf::from)
        {
            if apply_desktop_local_profile(&mut account, &dir) {
                account.quota_error = None;
                account.status_reason = None;
            }
        }
    }
    slim_claude_account_snapshots(&mut account);
    normalize_cached_desktop_plan_from_raw(&mut account);
    normalize_cached_desktop_quota_from_raw(&mut account);
    Some(account)
}

pub(super) fn list_accounts_at(root: &Path) -> Result<Vec<ClaudeAccount>, String> {
    let path = root.join(ACCOUNTS_INDEX_FILE);
    let index = match provider_account_index::store::<ClaudeAccountIndex>(&path)?.snapshot()? {
        IndexRead::Active(index) | IndexRead::Legacy(index) => index,
        IndexRead::Missing => return Ok(Vec::new()),
        IndexRead::InvalidLegacy(error) => {
            return Err(crate::error::file_corrupted_error(
                ACCOUNTS_INDEX_FILE,
                &path.to_string_lossy(),
                &error,
            ))
        }
    };
    let (accounts, _) = provider_account_index::load_indexed_details(
        index.accounts.iter().map(|summary| summary.id.as_str()),
        |id| load_detail(root, id),
    );
    // 只在遇到重复身份时查询一次当前账号。合并结果只用于展示，不删除原始文件和快照。
    let mut current = None;
    let mut kept: Vec<ClaudeAccount> = Vec::with_capacity(accounts.len());
    for account in accounts {
        if account.auth_mode == ClaudeAuthMode::DesktopOAuth {
            if let Some(i) = kept
                .iter()
                .position(|other| desktop_accounts_same_identity(other, &account))
            {
                let id = current.get_or_insert_with(|| {
                    provider_current_state::current_id_snapshot(root, "claude_desktop_account")
                        .ok()
                        .flatten()
                });
                let existing = kept.remove(i);
                let base = choose_desktop_duplicate_base(&existing, &account, id.as_deref());
                let other = if base.id == existing.id {
                    &account
                } else {
                    &existing
                };
                kept.push(merge_desktop_account_fields(base, other));
                continue;
            }
        }
        kept.push(account);
    }
    Ok(kept)
}
