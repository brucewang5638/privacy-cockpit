use crate::models::claude::{ClaudeAuthMode, ClaudeClient};
use crate::modules::{claude_account, logger};
use std::time::Instant;

fn validate_target(
    mode: &ClaudeAuthMode,
    expected: Option<ClaudeClient>,
) -> Result<ClaudeClient, String> {
    let client = mode.client();
    if expected.is_some_and(|target| target != client) {
        return Err("账号所属客户端已变化，请重新选择并核对。".to_string());
    }
    Ok(client)
}

pub(super) fn switch_account(
    account_id: String,
    expected_client: Option<ClaudeClient>,
) -> Result<String, String> {
    let started_at = Instant::now();
    logger::log_info(&format!(
        "[Claude Switch] 开始切换账号: account_id={}",
        account_id
    ));

    let account = claude_account::load_account(&account_id)
        .ok_or_else(|| format!("Claude account not found: {}", account_id))?;
    // 只读取一次账号。确认框打开后若授权目标变化，必须在关闭客户端或写入前中止。
    let client = validate_target(&account.auth_mode, expected_client)?;
    let mode = account.auth_mode.clone();
    let email = account.email.clone();
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    let _desktop_switch = if client == ClaudeClient::ClaudeDesktop {
        // Keep the live profile, outgoing backup and active account update
        // within one switch.
        Some(
            claude_account::CLAUDE_DESKTOP_SWITCH_LOCK
                .lock()
                .map_err(|_| "无法获取 Claude Desktop 切换锁")?,
        )
    } else {
        None
    };
    let sync_warning = claude_account::apply_claude_account(account, None)?;
    crate::modules::provider_current_state::record_switch_time(
        "Claude",
        &account_id,
        claude_account::touch_last_used,
    );
    crate::modules::provider_current_state::set_current_account_id(
        client.current_key(),
        Some(account_id.as_str()),
    )?;

    logger::log_info(&format!(
        "[Claude Switch] 切号成功: account_id={}, elapsed={}ms",
        account_id,
        started_at.elapsed().as_millis()
    ));
    let message = match mode {
        ClaudeAuthMode::DesktopGateway => {
            format!("Claude Desktop 供应商配置已应用: {}", email)
        }
        ClaudeAuthMode::DesktopOAuth => format!("Claude Desktop 登录态已切换: {}", email),
        ClaudeAuthMode::ApiKey => format!("Claude Code API Key 已应用: {}", email),
        _ => format!("切换完成: {}", email),
    };
    Ok(match sync_warning {
        Some(warning) => format!("{message}（{warning}）"),
        None => message,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_switch_refuses_a_changed_client_before_writing() {
        use ClaudeAuthMode::*;
        use ClaudeClient::*;
        for (mode, target, other) in [
            (OAuth, ClaudeCode, ClaudeDesktop),
            (SetupToken, ClaudeCode, ClaudeDesktop),
            (ApiKey, ClaudeCode, ClaudeDesktop),
            (DesktopOAuth, ClaudeDesktop, ClaudeCode),
            (DesktopGateway, ClaudeDesktop, ClaudeCode),
        ] {
            assert_eq!(validate_target(&mode, Some(target)), Ok(target));
            assert!(validate_target(&mode, Some(other)).is_err());
            assert_eq!(validate_target(&mode, None), Ok(target));
            assert_ne!(target.current_key(), other.current_key());
        }
    }
}
