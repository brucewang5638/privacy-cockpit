//! Unified read-only active-account resolver for Privacy Cockpit flagship platforms.
//!
//! Strictly separates:
//! - `selected_account_id`: user's last explicit choice inside Privacy Cockpit
//! - `local_config`: live read-only inspection of the client's local config/credential store
//! - `runtime_client`: live running client process identity (`not_checked` unless directly probed)
//!
//! Never exposes raw tokens, API keys, or unmasked third-party credentials.

mod claude;
pub use claude::{resolve_claude_code_active_account, resolve_claude_desktop_active_account};
use claude::{resolve_claude_active_account, resolve_claude_states};

use chrono::Utc;
use privacy_cockpit_core::account_identity::{
    mask_email_hint, resolve_candidate_match, ObservedAccountIdentity, PlatformActiveAccountState,
};

use crate::commands::account::AntigravityRuntimeTarget;
use crate::models::codex::CodexAccount;
use crate::modules::{account, antigravity_credential, claude_account, codex_account};

fn now_ts() -> i64 {
    Utc::now().timestamp()
}

fn default_runtime_not_checked(client_name: &str) -> ObservedAccountIdentity {
    ObservedAccountIdentity::not_checked(
        "RUNTIME_PROCESS_NOT_PROBED",
        format!("未探测运行中的 {client_name} 进程；若切号前客户端已在运行，请重启后再确认。"),
    )
}

fn match_codex_oauth_identity(
    identity: &codex_account::CodexOfficialOAuthIdentity,
    accounts: &[CodexAccount],
    checked_at: i64,
) -> ObservedAccountIdentity {
    let strong_ids: Vec<String> = accounts
        .iter()
        .filter(|account| {
            !account.is_api_key_auth()
                && !codex_account::is_chatgpt_plan_account(account)
                && codex_account::compare_official_oauth_identity(identity, account)
                    == codex_account::CodexOfficialOAuthIdentityMatch::Matched
        })
        .map(|a| a.id.clone())
        .collect();

    let email = identity.email.trim();
    let fallback_ids: Vec<String> = if strong_ids.is_empty() && !email.is_empty() {
        accounts
            .iter()
            .filter(|account| {
                !account.is_api_key_auth()
                    && !codex_account::is_chatgpt_plan_account(account)
                    && account.email.trim().eq_ignore_ascii_case(email)
                    && codex_account::compare_official_oauth_identity(identity, account)
                        == codex_account::CodexOfficialOAuthIdentityMatch::Unknown
            })
            .map(|a| a.id.clone())
            .collect()
    } else {
        Vec::new()
    };

    let hint = if email.is_empty() {
        None
    } else {
        Some(mask_email_hint(email))
    };

    resolve_candidate_match(
        strong_ids,
        fallback_ids,
        hint,
        "CODEX_UNMANAGED_LOGIN",
        "检测到本机 Codex 官方登录，但尚未纳管到账号中心（或与同邮箱工作区标识不匹配）。",
        "CODEX_IDENTITY_CONFLICT",
        checked_at,
    )
}

fn match_codex_api_key_identity(
    api_key: &str,
    accounts: &[CodexAccount],
    checked_at: i64,
) -> ObservedAccountIdentity {
    let trimmed = api_key.trim();
    let matches: Vec<String> = accounts
        .iter()
        .filter(|account| {
            account.is_api_key_auth()
                && !codex_account::is_chatgpt_plan_account(account)
                && account
                    .openai_api_key
                    .as_deref()
                    .map(str::trim)
                    .is_some_and(|key| key == trimmed)
        })
        .map(|a| a.id.clone())
        .collect();

    resolve_candidate_match(
        matches,
        Vec::new(),
        Some("API Key 登录".to_string()),
        "CODEX_UNMANAGED_API_KEY",
        "检测到本机 Codex API Key 登录，但该密钥未在账号中心纳管。",
        "CODEX_IDENTITY_CONFLICT",
        checked_at,
    )
}

pub fn resolve_codex_active_account() -> PlatformActiveAccountState {
    let checked_at = now_ts();
    let index_res = codex_account::load_account_index_checked();
    let selected_account_id = index_res
        .as_ref()
        .ok()
        .and_then(|idx| idx.current_account_id.clone());
    let home = codex_account::get_codex_home();
    let accounts = codex_account::list_accounts();

    let local_config = match index_res {
        Err(err) => ObservedAccountIdentity::read_error(
            "CODEX_INDEX_READ_ERROR",
            format!("无法读取账号中心 Codex 索引：{err}"),
            checked_at,
        ),
        Ok(_) => match codex_account::read_configured_codex_auth_value(&home) {
            Err(err) => ObservedAccountIdentity::read_error(
                "CODEX_AUTH_READ_ERROR",
                format!("无法读取本机 Codex 登录配置：{err}"),
                checked_at,
            ),
            Ok(auth_opt) => {
                if let Some(identity) = codex_account::read_official_oauth_identity(&home) {
                    match_codex_oauth_identity(&identity, &accounts, checked_at)
                } else if let Some(api_key) = auth_opt
                    .as_ref()
                    .and_then(|auth| auth.get("OPENAI_API_KEY"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    match_codex_api_key_identity(api_key, &accounts, checked_at)
                } else if auth_opt
                    .as_ref()
                    .and_then(|auth| auth.get("tokens"))
                    .is_some_and(|t| !t.is_null())
                {
                    ObservedAccountIdentity::read_error(
                        "CODEX_OAUTH_PARSE_ERROR",
                        "检测到本机 Codex tokens 字段，但无法解析出有效 OAuth 身份。",
                        checked_at,
                    )
                } else {
                    ObservedAccountIdentity::signed_out(
                        "CODEX_LOCAL_SIGNED_OUT",
                        "未检测到本机 Codex 登录凭据。",
                        checked_at,
                    )
                }
            }
        },
    };

    PlatformActiveAccountState {
        platform_id: "codex".to_string(),
        selected_account_id,
        local_config,
        runtime_client: default_runtime_not_checked("Codex"),
    }
}

pub fn resolve_antigravity_active_account(is_ide_target: bool) -> PlatformActiveAccountState {
    let checked_at = now_ts();
    let platform_id = if is_ide_target {
        "antigravity_ide"
    } else {
        "antigravity"
    };
    let runtime_target = if is_ide_target {
        AntigravityRuntimeTarget::Ide
    } else {
        AntigravityRuntimeTarget::Legacy
    };
    let bound_account_id = runtime_target.bound_account_id();
    let global_current_id = account::get_current_account_id().ok().flatten();
    let selected_account_id = bound_account_id.clone().or_else(|| global_current_id.clone());

    let local_config = match account::list_accounts() {
        Err(err) => ObservedAccountIdentity::read_error(
            "ANTIGRAVITY_LIST_READ_ERROR",
            format!("无法读取账号中心 Antigravity 列表：{err}"),
            checked_at,
        ),
        Ok(accounts) => {
            let mut preferred_ids: Vec<&str> = Vec::new();
            if let Some(id) = bound_account_id.as_deref() {
                preferred_ids.push(id);
            }
            if let Some(id) = global_current_id.as_deref() {
                if !preferred_ids.contains(&id) {
                    preferred_ids.push(id);
                }
            }
            match antigravity_credential::detect_live_antigravity_account_checked(
                is_ide_target,
                &preferred_ids,
                &accounts,
            ) {
                antigravity_credential::LiveAntigravityDetectionChecked::Matched(account_id) => {
                    let hint = accounts
                        .iter()
                        .find(|a| a.id == account_id)
                        .map(|a| mask_email_hint(&a.email))
                        .filter(|s| !s.is_empty());
                    ObservedAccountIdentity::confirmed(account_id, hint, checked_at)
                }
                antigravity_credential::LiveAntigravityDetectionChecked::ObservedUnmanaged => {
                    ObservedAccountIdentity::unmanaged(
                        None,
                        if is_ide_target {
                            "ANTIGRAVITY_IDE_UNMANAGED_LOGIN"
                        } else {
                            "ANTIGRAVITY_UNMANAGED_LOGIN"
                        },
                        if is_ide_target {
                            "检测到 Antigravity IDE 本机登录态，但尚未纳管到账号中心。"
                        } else {
                            "检测到 Antigravity 经典版登录态，但尚未纳管到账号中心。"
                        },
                        checked_at,
                    )
                }
                antigravity_credential::LiveAntigravityDetectionChecked::ReadError(err) => {
                    ObservedAccountIdentity::read_error(
                        if is_ide_target {
                            "ANTIGRAVITY_IDE_LOCAL_READ_ERROR"
                        } else {
                            "ANTIGRAVITY_LOCAL_READ_ERROR"
                        },
                        format!("无法读取本机 Antigravity 登录凭据：{err}"),
                        checked_at,
                    )
                }
                antigravity_credential::LiveAntigravityDetectionChecked::NotObserved => {
                    ObservedAccountIdentity::signed_out(
                        if is_ide_target {
                            "ANTIGRAVITY_IDE_LOCAL_SIGNED_OUT"
                        } else {
                            "ANTIGRAVITY_LOCAL_SIGNED_OUT"
                        },
                        if is_ide_target {
                            "未检测到 Antigravity IDE 独立目录登录态。"
                        } else {
                            "未检测到 Antigravity 本机登录态。"
                        },
                        checked_at,
                    )
                }
            }
        }
    };

    let client_label = if is_ide_target {
        "Antigravity IDE"
    } else {
        "Antigravity"
    };

    PlatformActiveAccountState {
        platform_id: platform_id.to_string(),
        selected_account_id,
        local_config,
        runtime_client: default_runtime_not_checked(client_label),
    }
}

pub fn resolve_platform_active_account(platform_id: &str) -> PlatformActiveAccountState {
    match platform_id.trim() {
        "codex" => resolve_codex_active_account(),
        "claude" | "claude_manager" => resolve_claude_active_account(),
        "claude_code" => resolve_claude_code_active_account(),
        "claude_desktop" => resolve_claude_desktop_active_account(),
        "antigravity" => resolve_antigravity_active_account(false),
        "antigravity_ide" => resolve_antigravity_active_account(true),
        other => PlatformActiveAccountState {
            platform_id: other.to_string(),
            selected_account_id: None,
            local_config: ObservedAccountIdentity::unsupported(
                "LOCAL_DETECTION_UNSUPPORTED",
                "当前平台暂不支持自动核对本机登录身份。",
            ),
            runtime_client: default_runtime_not_checked(other),
        },
    }
}

pub fn list_flagship_active_account_states() -> Vec<PlatformActiveAccountState> {
    let [combined, code, desktop] = resolve_claude_states(claude_account::list_accounts_checked(), now_ts());
    vec![
        resolve_codex_active_account(),
        combined,
        code,
        desktop,
        resolve_antigravity_active_account(false),
        resolve_antigravity_active_account(true),
    ]
}
