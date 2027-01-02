//! Claude Code 从本机读取授权，后台同步必须再次确认身份。
use super::{
    bound_cli_config_dirs, cli_accounts_same_identity, config_oauth_account, credentials_oauth,
    derive_account_from_snapshots, get_claude_code_global_config_path,
    get_default_claude_code_config_dir, load_account, read_claude_code_credentials,
    read_claude_code_credentials_for_sync, read_config_file, should_sync_cli_oauth_credentials,
    update_oauth_account_if_current, upsert_account_from_snapshots, ClaudeAccount, ClaudeAuthMode,
    CliCredentialSource,
};
use crate::modules::logger;
use serde_json::Value;
use std::path::Path;

pub fn import_cli_from_local() -> Result<ClaudeAccount, String> {
    let config_dir = get_default_claude_code_config_dir()?;
    import_cli_from_config_dir(&config_dir)
}

pub fn import_cli_from_config_dir(config_dir: &Path) -> Result<ClaudeAccount, String> {
    let credentials_raw = read_claude_code_credentials(config_dir);
    if credentials_oauth(&credentials_raw).is_none() {
        return Err(
            "未找到本机 Claude Code 登录信息，请先在 Claude Code 完成 OAuth 登录。".to_string(),
        );
    }

    let config_path = get_claude_code_global_config_path(config_dir)?;
    let config_raw = read_config_file(&config_path)?
        .ok_or_else(|| format!("未找到本机 Claude Code 配置文件: {}", config_path.display()))?;
    if config_oauth_account(&config_raw).is_none() {
        return Err(
            "本机 Claude Code 配置缺少 oauthAccount，请先在 Claude Code 完成登录。".to_string(),
        );
    }

    upsert_account_from_snapshots(credentials_raw, config_raw)
}

pub fn sync_cli_account_from_config_dir_if_same(
    account_id: &str,
    config_dir: &Path,
) -> Result<Option<ClaudeAccount>, String> {
    sync_cli_account_from_config_dir(
        account_id,
        config_dir,
        CliCredentialSource::Explicit,
        read_claude_code_credentials_for_sync,
    )
}

pub(super) fn sync_cli_account_from_config_dir(
    account_id: &str,
    config_dir: &Path,
    source: CliCredentialSource<'_>,
    read_credentials: impl FnOnce(&Path) -> Result<Value, String>,
) -> Result<Option<ClaudeAccount>, String> {
    let existing = load_account(account_id).ok_or_else(|| "Claude 账号不存在".to_string())?;
    if !matches!(
        existing.auth_mode,
        ClaudeAuthMode::OAuth | ClaudeAuthMode::SetupToken
    ) {
        return Ok(None);
    }

    let verified_config = if source != CliCredentialSource::Explicit {
        let config_path = get_claude_code_global_config_path(config_dir)?;
        let Some(config) = read_config_file(&config_path)? else {
            return Ok(None);
        };
        if !source.matches_account(&existing, &config) {
            return Ok(None);
        }
        Some(config)
    } else {
        None
    };
    let credentials_raw = read_credentials(config_dir)?;
    if credentials_oauth(&credentials_raw).is_none() {
        return Ok(None);
    }
    let existing = load_account(account_id).ok_or_else(|| "Claude 账号不存在".to_string())?;
    if !matches!(
        existing.auth_mode,
        ClaudeAuthMode::OAuth | ClaudeAuthMode::SetupToken
    ) {
        return Ok(None);
    }
    if !should_sync_cli_oauth_credentials(
        existing.claude_credentials_raw.as_ref(),
        &credentials_raw,
    ) {
        logger::log_info(&format!(
            "[Claude CLI] 保留账号凭证：实例凭证为空、较旧或无法确认更新，account_id={}",
            account_id
        ));
        return Ok(None);
    }
    let config_path = get_claude_code_global_config_path(config_dir)?;
    let Some(config_raw) = read_config_file(&config_path)? else {
        return Ok(None);
    };
    if config_oauth_account(&config_raw).is_none()
        || verified_config.as_ref().is_some_and(|before| {
            config_oauth_account(before) != config_oauth_account(&config_raw)
                || !source.matches_account(&existing, &config_raw)
        })
    {
        return Ok(None);
    }

    let incoming =
        derive_account_from_snapshots(credentials_raw, config_raw, Some(existing.clone()))?;
    if !cli_accounts_same_identity(&existing, &incoming) {
        logger::log_warn(&format!(
            "[Claude CLI] 跳过实例登录态同步：绑定账号与实例目录账号不一致，bind_id={}, config_dir={}",
            account_id,
            config_dir.display()
        ));
        return Ok(None);
    }

    if incoming.claude_credentials_raw == existing.claude_credentials_raw
        && incoming.claude_config_raw == existing.claude_config_raw
    {
        return Ok(Some(existing));
    }

    if let CliCredentialSource::BoundInstance(bound_default_dir) = source {
        if !bound_cli_config_dirs(
            &crate::modules::claude_instance::load_instance_store()?,
            account_id,
            bound_default_dir.map(Path::to_path_buf),
        )
        .contains(config_dir)
        {
            return Ok(None);
        }
    }

    logger::log_info(&format!(
        "[Claude CLI] 同步实例目录登录态到账号快照: account_id={}, config_dir={}",
        account_id,
        config_dir.display()
    ));
    update_oauth_account_if_current(account_id, &existing.claude_credentials_raw, |current| {
        *current = derive_account_from_snapshots(
            incoming
                .claude_credentials_raw
                .clone()
                .unwrap_or(Value::Null),
            incoming.claude_config_raw.clone().unwrap_or(Value::Null),
            Some(current.clone()),
        )?;
        Ok(())
    })
    .map(Some)
}
