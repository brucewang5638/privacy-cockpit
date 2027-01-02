//! 两个客户端各自核对。汇总仅用于兼容旧调用，不能作为任一客户端的切号回执。
use super::{default_runtime_not_checked, now_ts};
use crate::models::claude::{ClaudeAccount, ClaudeAuthMode, ClaudeClient};
use crate::modules::{account, claude_account};
use privacy_cockpit_core::account_identity::{
    mask_email_hint, resolve_candidate_match, ObservedAccountIdentity, PlatformActiveAccountState,
};
use std::{fs, path::PathBuf};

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

// 登录状态核对只过滤失效引用，不能因本轮详情读取不完整就清除用户的选择。
fn claude_selected_id(
    client: ClaudeClient,
    snapshot: &Result<Vec<ClaudeAccount>, String>,
) -> Option<String> {
    let accounts = snapshot.as_ref().ok()?;
    let root = account::data_dir_for_read().ok()?;
    crate::modules::provider_current_state::current_id_snapshot(&root, client.current_key())
        .ok()?
        .filter(|id| {
            accounts
                .iter()
                .any(|a| a.id == *id && a.auth_mode.client() == client)
        })
}

pub fn resolve_claude_code_active_account() -> PlatformActiveAccountState {
    resolve_claude_code_from(&claude_account::list_accounts_checked(), now_ts())
}

fn resolve_claude_code_from(
    accounts_res: &Result<Vec<ClaudeAccount>, String>,
    checked_at: i64,
) -> PlatformActiveAccountState {
    let selected_account_id = claude_selected_id(ClaudeClient::ClaudeCode, accounts_res);
    let accounts = accounts_res.as_deref().unwrap_or_default();

    let local_config = match accounts_res {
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
                                let fallback_ids: Vec<String> = if strong_ids.is_empty()
                                    && email.is_some()
                                {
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

fn desktop_member_ids(
    accounts: &[ClaudeAccount],
    email: Option<&str>,
    org: Option<&str>,
) -> Vec<String> {
    let Some(email) = email else {
        return Vec::new();
    };
    accounts
        .iter()
        .filter(|account| account.auth_mode.client() == ClaudeClient::ClaudeDesktop)
        .filter(|account| account.email.trim().eq_ignore_ascii_case(email))
        .filter(|account| {
            org.is_none_or(|org| {
                account
                    .organization_uuid
                    .as_deref()
                    .map(str::trim)
                    .is_none_or(|id| id.is_empty() || id == org)
            })
        })
        .map(|account| account.id.clone())
        .collect()
}

pub fn resolve_claude_desktop_active_account() -> PlatformActiveAccountState {
    resolve_claude_desktop_from(&claude_account::list_accounts_checked(), now_ts())
}

fn resolve_claude_desktop_from(
    accounts_res: &Result<Vec<ClaudeAccount>, String>,
    checked_at: i64,
) -> PlatformActiveAccountState {
    let selected_account_id = claude_selected_id(ClaudeClient::ClaudeDesktop, accounts_res);

    let local_config = match accounts_res {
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
                                let strong_ids = desktop_member_ids(list, email, org_uuid);
                                // 组织由多人共享。没有成员邮箱或邮箱不符时，不能靠组织 ID 补认账号。
                                resolve_candidate_match(
                                    strong_ids,
                                    Vec::new(),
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

// 汇总字段只能容纳一个 ID，两个客户端各有选择时不替用户决定优先级。
fn combined_selection(code: Option<&str>, desktop: Option<&str>) -> Option<String> {
    match (code, desktop) {
        (Some(a), Some(b)) if a != b => None,
        _ => code.or(desktop).map(str::to_owned),
    }
}

fn merge_claude_code_and_desktop_states(
    code_state: &PlatformActiveAccountState,
    desktop_state: &PlatformActiveAccountState,
    checked_at: i64,
) -> ObservedAccountIdentity {
    use privacy_cockpit_core::account_identity::ActiveAccountStatus::*;
    let code = &code_state.local_config;
    let desktop = &desktop_state.local_config;
    match (code.status, desktop.status) {
        (Confirmed, Confirmed) if code.account_id != desktop.account_id => {
            let mut summary = ObservedAccountIdentity::not_checked(
                "CLAUDE_SEPARATE_CLIENTS",
                "Claude Code 和 Claude Desktop 分别使用不同账号，请查看各客户端的核对结果。",
            );
            summary.checked_at = Some(checked_at);
            summary
        }
        (Conflict, _) => code.clone(),
        (_, Conflict) => desktop.clone(),
        (ReadError, _) => code.clone(),
        (_, ReadError) => desktop.clone(),
        (Confirmed, _) => code.clone(),
        (_, Confirmed) => desktop.clone(),
        (Unmanaged, _) => code.clone(),
        (_, Unmanaged | Unsupported) => desktop.clone(),
        _ => code.clone(),
    }
}

pub(super) fn resolve_claude_active_account() -> PlatformActiveAccountState {
    let [combined, _, _] = resolve_claude_states(claude_account::list_accounts_checked(), now_ts());
    combined
}

// 同一轮只读一次账号列表、各探测一次本机配置，避免汇总与分项来自不同快照。
pub(super) fn resolve_claude_states(
    snapshot: Result<Vec<ClaudeAccount>, String>,
    checked_at: i64,
) -> [PlatformActiveAccountState; 3] {
    let code_state = resolve_claude_code_from(&snapshot, checked_at);
    let desktop_state = resolve_claude_desktop_from(&snapshot, checked_at);
    let selected_account_id = combined_selection(
        code_state.selected_account_id.as_deref(),
        desktop_state.selected_account_id.as_deref(),
    );
    let local_config =
        merge_claude_code_and_desktop_states(&code_state, &desktop_state, checked_at);

    let combined = PlatformActiveAccountState {
        platform_id: "claude_manager".to_string(),
        selected_account_id,
        local_config,
        runtime_client: default_runtime_not_checked("Claude"),
    };
    [combined, code_state, desktop_state]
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
    fn claude_desktop_needs_a_member_match_in_the_right_client() {
        let accounts: Vec<ClaudeAccount> = ["oauth", "desktop_oauth", "desktop_gateway"]
            .into_iter()
            .map(|mode| {
                serde_json::from_value(serde_json::json!({
                    "id": mode, "email": "one@example.test", "organization_uuid": "org",
                    "auth_mode": mode, "created_at": 0, "last_used": 0
                }))
                .unwrap()
            })
            .collect();
        assert!(desktop_member_ids(&accounts, None, Some("org")).is_empty());
        assert!(desktop_member_ids(&accounts, Some("two@example.test"), Some("org")).is_empty());
        assert!(desktop_member_ids(&accounts, Some("one@example.test"), Some("other")).is_empty());
        assert_eq!(
            desktop_member_ids(&accounts, Some("ONE@example.test"), Some("org")),
            vec!["desktop_oauth", "desktop_gateway"]
        );
    }

    #[test]
    fn claude_choices_are_independent() {
        assert_eq!(combined_selection(Some("code"), Some("desk")), None);
        assert_eq!(
            combined_selection(Some("code"), None).as_deref(),
            Some("code")
        );
        assert_eq!(
            combined_selection(None, Some("desk")).as_deref(),
            Some("desk")
        );
    }

    #[test]
    fn claude_batch_preserves_one_index_failure_across_all_views() {
        let states = resolve_claude_states(Err("fixture".into()), 123);
        for state in states {
            assert_eq!(state.local_config.status, ActiveAccountStatus::ReadError);
            assert_eq!(state.local_config.checked_at, Some(123));
            assert_eq!(
                state.local_config.reason_code.as_deref(),
                Some("CLAUDE_INDEX_READ_ERROR")
            );
            assert!(state.selected_account_id.is_none());
        }
    }

    #[test]
    fn claude_separate_logins_are_normal_and_preserve_real_errors() {
        let code_a = mk_state(
            "claude_code",
            ObservedAccountIdentity::confirmed("acc-a".into(), None, 10),
        );
        let desk_b = mk_state(
            "claude_desktop",
            ObservedAccountIdentity::confirmed("acc-b".into(), None, 10),
        );
        let merged = merge_claude_code_and_desktop_states(&code_a, &desk_b, 20);
        assert_eq!(merged.status, ActiveAccountStatus::NotChecked);
        assert_eq!(
            merged.reason_code.as_deref(),
            Some("CLAUDE_SEPARATE_CLIENTS")
        );
        assert!(merged.conflict_account_ids.is_empty());
        assert!(merged.account_id.is_none());

        let desk_a = mk_state(
            "claude_desktop",
            ObservedAccountIdentity::confirmed("acc-a".into(), None, 10),
        );
        let same = merge_claude_code_and_desktop_states(&code_a, &desk_a, 20);
        assert_eq!(same.status, ActiveAccountStatus::Confirmed);
        assert_eq!(same.account_id.as_deref(), Some("acc-a"));

        let desk_err = mk_state(
            "claude_desktop",
            ObservedAccountIdentity::read_error("DESK_ERR", "corrupt", 10),
        );
        let preserved = merge_claude_code_and_desktop_states(&code_a, &desk_err, 20);
        assert_eq!(preserved.status, ActiveAccountStatus::ReadError);
        assert_eq!(preserved.reason_code.as_deref(), Some("DESK_ERR"));
    }
}
