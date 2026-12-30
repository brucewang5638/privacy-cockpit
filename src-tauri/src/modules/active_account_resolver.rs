//! Unified read-only active-account resolver for Privacy Cockpit flagship platforms.
//!
//! Strictly separates:
//! - `selected_account_id`: user's last explicit choice inside Privacy Cockpit
//! - `local_config`: live read-only inspection of the client's local config/credential store
//! - `runtime_client`: live running client process identity (`not_checked` unless directly probed)
//!
//! Never exposes raw tokens, API keys, or unmasked third-party credentials.

use std::fs;
use std::path::PathBuf;

use chrono::Utc;
use privacy_cockpit_core::account_identity::{
    mask_email_hint, resolve_candidate_match, ObservedAccountIdentity, PlatformActiveAccountState,
};

use crate::commands::account::AntigravityRuntimeTarget;
use crate::models::claude::ClaudeAuthMode;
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

fn read_json_object_optional(path: &std::path::Path) -> Result<Option<serde_json::Value>, String> {
    match fs::read_to_string(path) {
        Ok(raw) => serde_json::from_str::<serde_json::Value>(&raw)
            .map(Some)
            .map_err(|e| format!("{} JSON 解析失败：{e}", path.display())),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!("读取 {} 失败：{err}", path.display())),
    }
}

fn resolve_claude_config_dir() -> Result<PathBuf, String> {
    if let Ok(raw) = std::env::var("CLAUDE_CONFIG_DIR") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    claude_account::get_default_claude_code_config_dir()
}

pub fn resolve_claude_code_active_account() -> PlatformActiveAccountState {
    let checked_at = now_ts();
    let accounts_res = claude_account::list_accounts_checked();
    let (accounts, selected_account_id) = match &accounts_res {
        Ok(list) => {
            let sel = crate::modules::provider_current_state::resolve_existing_current_account_id(
                "claude_code_account",
                list.iter().map(|a| a.id.as_str()),
            );
            (list.as_slice(), sel)
        }
        Err(_) => (&[][..], None),
    };

    let local_config = match &accounts_res {
        Err(err) => ObservedAccountIdentity::read_error(
            "CLAUDE_INDEX_READ_ERROR",
            format!("无法读取账号中心 Claude 列表：{err}"),
            checked_at,
        ),
        Ok(_) => match resolve_claude_config_dir() {
            Err(err) => ObservedAccountIdentity::read_error(
                "CLAUDE_CONFIG_DIR_ERROR",
                format!("无法定位 Claude Code 配置目录：{err}"),
                checked_at,
            ),
            Ok(config_dir) => {
                let settings_path = config_dir.join("settings.json");
                let global_path = if config_dir.join("config.json").exists() {
                    config_dir.join("config.json")
                } else if std::env::var("CLAUDE_CONFIG_DIR")
                    .ok()
                    .is_some_and(|v| !v.trim().is_empty())
                {
                    config_dir.join(".claude.json")
                } else {
                    dirs::home_dir()
                        .map(|h| h.join(".claude.json"))
                        .unwrap_or_else(|| config_dir.join(".claude.json"))
                };

                let settings_res = read_json_object_optional(&settings_path);
                let global_res = read_json_object_optional(&global_path);

                match (settings_res, global_res) {
                    (Err(err), _) | (_, Err(err)) => ObservedAccountIdentity::read_error(
                        "CLAUDE_LOCAL_CONFIG_READ_ERROR",
                        format!("无法读取本机 Claude Code 登录配置：{err}"),
                        checked_at,
                    ),
                    (Ok(settings_opt), Ok(global_opt)) => {
                        let api_key = settings_opt
                            .as_ref()
                            .and_then(|v| v.get("env"))
                            .and_then(|env| {
                                env.get("ANTHROPIC_AUTH_TOKEN")
                                    .or_else(|| env.get("ANTHROPIC_API_KEY"))
                            })
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty());

                        if let Some(key) = api_key {
                            let matches: Vec<String> = accounts
                                .iter()
                                .filter(|a| {
                                    a.auth_mode == ClaudeAuthMode::ApiKey
                                        && a.api_key
                                            .as_deref()
                                            .map(str::trim)
                                            .is_some_and(|saved| saved == key)
                                })
                                .map(|a| a.id.clone())
                                .collect();
                            resolve_candidate_match(
                                matches,
                                Vec::new(),
                                Some("API Key 登录".to_string()),
                                "CLAUDE_UNMANAGED_API_KEY",
                                "检测到本机 Claude Code API Key 配置，但未在账号中心纳管。",
                                "CLAUDE_IDENTITY_CONFLICT",
                                checked_at,
                            )
                        } else if let Some(oauth) = global_opt
                            .as_ref()
                            .and_then(|v| v.get("oauthAccount"))
                            .and_then(|v| v.as_object())
                        {
                            let uuid = oauth
                                .get("accountUuid")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty());
                            let email = oauth
                                .get("emailAddress")
                                .and_then(|v| v.as_str())
                                .map(str::trim)
                                .filter(|s| !s.is_empty());

                            if uuid.is_none() && email.is_none() {
                                ObservedAccountIdentity::signed_out(
                                    "CLAUDE_CODE_LOCAL_SIGNED_OUT",
                                    "Claude Code 配置中未找到有效的 OAuth 账号标识。",
                                    checked_at,
                                )
                            } else {
                                let strong_ids: Vec<String> = if let Some(u) = uuid {
                                    accounts
                                        .iter()
                                        .filter(|a| {
                                            matches!(
                                                a.auth_mode,
                                                ClaudeAuthMode::OAuth | ClaudeAuthMode::SetupToken
                                            ) && a
                                                .account_uuid
                                                .as_deref()
                                                .map(str::trim)
                                                .is_some_and(|saved| saved == u)
                                        })
                                        .map(|a| a.id.clone())
                                        .collect()
                                } else {
                                    Vec::new()
                                };
                                let fallback_ids: Vec<String> =
                                    if strong_ids.is_empty() && email.is_some() {
                                        let target_email = email.unwrap();
                                        accounts
                                            .iter()
                                            .filter(|a| {
                                                matches!(
                                                    a.auth_mode,
                                                    ClaudeAuthMode::OAuth | ClaudeAuthMode::SetupToken
                                                ) && a.email.trim().eq_ignore_ascii_case(target_email)
                                                    && (uuid.is_none()
                                                        || a.account_uuid
                                                            .as_deref()
                                                            .map(str::trim)
                                                            .filter(|s| !s.is_empty())
                                                            .is_none())
                                            })
                                            .map(|a| a.id.clone())
                                            .collect()
                                    } else {
                                        Vec::new()
                                    };
                                let hint = email.map(mask_email_hint);
                                resolve_candidate_match(
                                    strong_ids,
                                    fallback_ids,
                                    hint,
                                    "CLAUDE_UNMANAGED_LOGIN",
                                    "检测到本机 Claude Code OAuth 登录，但尚未纳管到账号中心。",
                                    "CLAUDE_IDENTITY_CONFLICT",
                                    checked_at,
                                )
                            }
                        } else {
                            ObservedAccountIdentity::signed_out(
                                "CLAUDE_CODE_LOCAL_SIGNED_OUT",
                                "未检测到本机 Claude Code 登录配置。",
                                checked_at,
                            )
                        }
                    }
                }
            }
        },
    };

    PlatformActiveAccountState {
        platform_id: "claude_code".to_string(),
        selected_account_id,
        local_config,
        runtime_client: default_runtime_not_checked("Claude Code"),
    }
}

pub fn resolve_claude_desktop_active_account() -> PlatformActiveAccountState {
    let checked_at = now_ts();
    let accounts_res = claude_account::list_accounts_checked();
    let selected_account_id = accounts_res.as_ref().ok().and_then(|list| {
        crate::modules::provider_current_state::resolve_existing_current_account_id(
            "claude_desktop_account",
            list.iter().map(|a| a.id.as_str()),
        )
    });

    let local_config = match &accounts_res {
        Err(err) => ObservedAccountIdentity::read_error(
            "CLAUDE_INDEX_READ_ERROR",
            format!("无法读取账号中心 Claude 列表：{err}"),
            checked_at,
        ),
        Ok(list) => match claude_account::get_default_claude_desktop_user_data_dir() {
            Err(err) => ObservedAccountIdentity::read_error(
                "CLAUDE_DESKTOP_DIR_ERROR",
                format!("无法定位 Claude Desktop 数据目录：{err}"),
                checked_at,
            ),
            Ok(user_data_dir) => {
                if !user_data_dir.exists() {
                    ObservedAccountIdentity::signed_out(
                        "CLAUDE_DESKTOP_LOCAL_SIGNED_OUT",
                        "未检测到 Claude Desktop 本地数据目录。",
                        checked_at,
                    )
                } else {
                    let config_path = user_data_dir.join("config.json");
                    match read_json_object_optional(&config_path) {
                        Err(err) => ObservedAccountIdentity::read_error(
                            "CLAUDE_DESKTOP_CONFIG_READ_ERROR",
                            format!("无法读取 Claude Desktop 配置：{err}"),
                            checked_at,
                        ),
                        Ok(cfg_opt) => {
                            let has_encrypted_session = user_data_dir.join("Cookies").exists()
                                || user_data_dir.join("Network").join("Cookies").exists()
                                || user_data_dir.join("Local State").exists();
                            let email = cfg_opt.as_ref().and_then(|v| {
                                v.get("email")
                                    .or_else(|| v.pointer("/account/email"))
                                    .or_else(|| v.pointer("/oauthAccount/emailAddress"))
                                    .and_then(|e| e.as_str())
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                            });
                            let org_uuid = cfg_opt.as_ref().and_then(|v| {
                                v.get("lastActiveOrg")
                                    .or_else(|| v.pointer("/account/organizationUuid"))
                                    .and_then(|e| e.as_str())
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                            });

                            if email.is_some() || org_uuid.is_some() {
                                let desktop_accounts: Vec<_> = list
                                    .iter()
                                    .filter(|a| {
                                        matches!(
                                            a.auth_mode,
                                            ClaudeAuthMode::DesktopOAuth
                                                | ClaudeAuthMode::DesktopGateway
                                        )
                                    })
                                    .collect();
                                let strong_ids: Vec<String> = if let Some(em) = email {
                                    desktop_accounts
                                        .iter()
                                        .filter(|a| {
                                            a.email.trim().eq_ignore_ascii_case(em)
                                                && org_uuid.map_or(true, |org| {
                                                    a.organization_uuid
                                                        .as_deref()
                                                        .map(str::trim)
                                                        .is_none_or(|s| s.is_empty() || s == org)
                                                })
                                        })
                                        .map(|a| a.id.clone())
                                        .collect()
                                } else {
                                    Vec::new()
                                };
                                let fallback_ids: Vec<String> =
                                    if strong_ids.is_empty() && org_uuid.is_some() {
                                        let target_org = org_uuid.unwrap();
                                        desktop_accounts
                                            .iter()
                                            .filter(|a| {
                                                a.organization_uuid
                                                    .as_deref()
                                                    .map(str::trim)
                                                    .is_some_and(|s| s == target_org)
                                            })
                                            .map(|a| a.id.clone())
                                            .collect()
                                    } else {
                                        Vec::new()
                                    };
                                resolve_candidate_match(
                                    strong_ids,
                                    fallback_ids,
                                    email.map(mask_email_hint),
                                    "CLAUDE_DESKTOP_UNMANAGED_LOGIN",
                                    "检测到 Claude Desktop 本地配置，但未在账号中心纳管。",
                                    "CLAUDE_DESKTOP_IDENTITY_CONFLICT",
                                    checked_at,
                                )
                            } else if has_encrypted_session {
                                ObservedAccountIdentity::unsupported(
                                    "CLAUDE_DESKTOP_IDENTITY_ENCRYPTED",
                                    "检测到 Claude Desktop 本地会话，但凭据受系统加密保护，当前无法自动核对真实登录账号；仅记录上次选择。",
                                )
                            } else {
                                ObservedAccountIdentity::signed_out(
                                    "CLAUDE_DESKTOP_LOCAL_SIGNED_OUT",
                                    "未检测到 Claude Desktop 登录会话。",
                                    checked_at,
                                )
                            }
                        }
                    }
                }
            }
        },
    };

    PlatformActiveAccountState {
        platform_id: "claude_desktop".to_string(),
        selected_account_id,
        local_config,
        runtime_client: default_runtime_not_checked("Claude Desktop"),
    }
}

pub(crate) fn merge_claude_code_and_desktop_states(
    code_state: PlatformActiveAccountState,
    desktop_state: PlatformActiveAccountState,
    checked_at: i64,
) -> ObservedAccountIdentity {
    use privacy_cockpit_core::account_identity::ActiveAccountStatus;
    match (code_state.local_config.status, desktop_state.local_config.status) {
        (ActiveAccountStatus::Confirmed, ActiveAccountStatus::Confirmed) => {
            let code_id = code_state.local_config.account_id.clone();
            let desktop_id = desktop_state.local_config.account_id.clone();
            if code_id.is_some() && desktop_id.is_some() && code_id != desktop_id {
                let mut ids = Vec::new();
                if let Some(a) = code_id {
                    ids.push(a);
                }
                if let Some(b) = desktop_id {
                    if !ids.contains(&b) {
                        ids.push(b);
                    }
                }
                ObservedAccountIdentity {
                    status: ActiveAccountStatus::Conflict,
                    account_id: None,
                    display_hint: None,
                    conflict_account_ids: ids,
                    reason_code: Some("CLAUDE_CODE_DESKTOP_CONFLICT".to_string()),
                    detail: Some(
                        "检测到 Claude Code 与 Claude Desktop 本机登录了不同账号，请分别核对。"
                            .to_string(),
                    ),
                    checked_at: Some(checked_at),
                }
            } else {
                code_state.local_config
            }
        }
        (ActiveAccountStatus::Conflict, _) => code_state.local_config,
        (_, ActiveAccountStatus::Conflict) => desktop_state.local_config,
        (ActiveAccountStatus::ReadError, _) => code_state.local_config,
        (_, ActiveAccountStatus::ReadError) => desktop_state.local_config,
        (ActiveAccountStatus::Confirmed, _) => code_state.local_config,
        (_, ActiveAccountStatus::Confirmed) => desktop_state.local_config,
        (ActiveAccountStatus::Unmanaged, _) => code_state.local_config,
        (_, ActiveAccountStatus::Unmanaged) => desktop_state.local_config,
        (_, ActiveAccountStatus::Unsupported) => desktop_state.local_config,
        (ActiveAccountStatus::Unsupported, _) => code_state.local_config,
        _ => code_state.local_config,
    }
}

pub fn resolve_claude_active_account() -> PlatformActiveAccountState {
    let checked_at = now_ts();
    let code_state = resolve_claude_code_active_account();
    let desktop_state = resolve_claude_desktop_active_account();
    let selected_account_id = code_state
        .selected_account_id
        .clone()
        .or_else(|| desktop_state.selected_account_id.clone());

    let local_config = merge_claude_code_and_desktop_states(code_state, desktop_state, checked_at);

    PlatformActiveAccountState {
        platform_id: "claude_manager".to_string(),
        selected_account_id,
        local_config,
        runtime_client: default_runtime_not_checked("Claude"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use privacy_cockpit_core::account_identity::ActiveAccountStatus;

    fn mk_state(platform: &str, obs: ObservedAccountIdentity) -> PlatformActiveAccountState {
        PlatformActiveAccountState {
            platform_id: platform.to_string(),
            selected_account_id: None,
            local_config: obs,
            runtime_client: default_runtime_not_checked(platform),
        }
    }

    #[test]
    fn claude_merge_detects_code_vs_desktop_conflict_and_preserves_errors() {
        let code_a = mk_state("claude_code", ObservedAccountIdentity::confirmed("acc-a".into(), None, 10));
        let desk_b = mk_state("claude_desktop", ObservedAccountIdentity::confirmed("acc-b".into(), None, 10));
        let merged = merge_claude_code_and_desktop_states(code_a.clone(), desk_b, 20);
        assert_eq!(merged.status, ActiveAccountStatus::Conflict);
        assert_eq!(merged.conflict_account_ids, vec!["acc-a".to_string(), "acc-b".to_string()]);

        let desk_a = mk_state("claude_desktop", ObservedAccountIdentity::confirmed("acc-a".into(), None, 10));
        let same = merge_claude_code_and_desktop_states(code_a.clone(), desk_a, 20);
        assert_eq!(same.status, ActiveAccountStatus::Confirmed);
        assert_eq!(same.account_id.as_deref(), Some("acc-a"));

        let desk_err = mk_state(
            "claude_desktop",
            ObservedAccountIdentity::read_error("DESK_ERR", "corrupt", 10),
        );
        let preserved = merge_claude_code_and_desktop_states(code_a, desk_err, 20);
        assert_eq!(preserved.status, ActiveAccountStatus::ReadError);
        assert_eq!(preserved.reason_code.as_deref(), Some("DESK_ERR"));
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
    vec![
        resolve_codex_active_account(),
        resolve_claude_active_account(),
        resolve_claude_code_active_account(),
        resolve_claude_desktop_active_account(),
        resolve_antigravity_active_account(false),
        resolve_antigravity_active_account(true),
    ]
}
