//! Thin desktop adapter over `privacy_cockpit_core::vault_migration`.
//! All core discovery, static SQL parsing, read-only SQLite preview, and DPAPI
//! provider storage live inside the standalone `privacy-cockpit-core` crate.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

pub use privacy_cockpit_core::vault_migration::*;

struct DesktopIdentityProbe;

impl LiveIdentityProbe for DesktopIdentityProbe {
    fn probe_codebuddy_vscode_ext(&self) -> Option<(String, String, String, String)> {
        let roots = crate::modules::vscode_paths::vscode_data_root_candidates().ok()?;
        for root in roots {
            let db = crate::modules::vscode_paths::vscode_state_db_path(&root);
            if !db.is_file() {
                continue;
            }
            if let Ok(Some(secret)) =
                crate::modules::vscode_inject::read_vscode_ext_secret_storage_value(
                    "tencent-cloud.coding-copilot",
                    "Tencent-Cloud.coding-copilot.new.accessToken",
                    Some(root.to_string_lossy().as_ref()),
                )
            {
                if let Some((pid, label, detail)) = parse_codebuddy_label_and_region(&secret) {
                    return Some((pid, label, detail, root.to_string_lossy().to_string()));
                }
            }
        }
        None
    }

    fn probe_platform(&self, platform_id: &str, source_name: &str) -> Option<(String, String)> {
        match platform_id {
            "antigravity" | "antigravity_ide" => {
                crate::modules::antigravity_credential::read_live_antigravity_credential_silent()
                    .ok()
                    .flatten()
                    .and_then(|obs| obs.verified_email)
                    .map(|em| (em, format!("{source_name} 本机登录态")))
            }
            "cursor" => crate::modules::cursor_account::read_local_cursor_auth()
                .ok()
                .flatten()
                .map(|p| (p.email, "Cursor 本机登录态".to_string())),
            "windsurf" => crate::modules::windsurf_account::read_local_login_hint()
                .map(|h| (h, "Windsurf 本机登录态".to_string())),
            "kiro" => crate::modules::kiro_account::read_local_profile_json()
                .ok()
                .flatten()
                .and_then(|v| {
                    v.get("email")
                        .or_else(|| v.get("userEmail"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|em| (em.to_string(), "Kiro 本机登录态".to_string()))
                }),
            "codebuddy" => crate::modules::codebuddy_account::import_payload_from_local()
                .ok()
                .flatten()
                .map(|p| (p.email, "CodeBuddy 本机登录态".to_string())),
            "codebuddy_cn" => crate::modules::codebuddy_cn_account::import_payload_from_local()
                .ok()
                .flatten()
                .map(|p| (p.email, "CodeBuddy CN 本机登录态".to_string())),
            "workbuddy" => crate::modules::workbuddy_account::import_payload_from_local()
                .ok()
                .flatten()
                .map(|p| (p.email, "WorkBuddy 本机登录态".to_string())),
            "minimaxcode" => crate::modules::minimax_code_account::import_payload_from_local()
                .ok()
                .and_then(|list| list.into_iter().next())
                .map(|p| (p.email, "MiniMax Code 本机登录态".to_string())),
            "trae" | "trae_cn" | "trae_solo" | "trae_solo_cn" => {
                let kind = match platform_id {
                    "trae_cn" => crate::modules::trae_account::TraePlatformKind::TraeCn,
                    "trae_solo" => crate::modules::trae_account::TraePlatformKind::TraeSolo,
                    "trae_solo_cn" => crate::modules::trae_account::TraePlatformKind::TraeSoloCn,
                    _ => crate::modules::trae_account::TraePlatformKind::Trae,
                };
                crate::modules::trae_account::read_local_trae_auth_for_platform(kind)
                    .ok()
                    .flatten()
                    .map(|p| (p.email, format!("{source_name} 本机登录态")))
            }
            "zed" => crate::modules::zed_account::read_credentials_from_keychain()
                .ok()
                .flatten()
                .map(|c| (c.user_id, "Zed 钥匙串登录态".to_string())),
            _ => None,
        }
    }
}

pub fn scan_extractable_accounts(
    platform_filter: Option<&str>,
    existing_accounts: &[ExistingAccountRef],
    existing_providers: &[ExistingProviderRef],
    vault_dir: &Path,
) -> UnifiedScanResult {
    scan_extractable_accounts_with_probe(
        platform_filter,
        existing_accounts,
        existing_providers,
        vault_dir,
        &DesktopIdentityProbe,
    )
}

/// Imports a CodeBuddy / CodeBuddy CN account from the VS Code extension
/// (`tencent-cloud.coding-copilot`) or CodeBuddy CLI (`Tencent-Cloud.coding-copilot.info`)
/// without modifying the external source files.
pub fn import_codebuddy_from_extension_or_cli(region: &str) -> Result<String, String> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let local_app = dirs::data_local_dir();

    if region == "cli" {
        let auth_file = codebuddy_cli_auth_file(&home, local_app.as_deref());
        let logged_out = PathBuf::from(format!("{}.logged-out", auth_file.to_string_lossy()));
        if logged_out.exists() {
            return Err("CodeBuddy CLI 当前处于已登出状态。".to_string());
        }
        let secret = fs::read_to_string(&auth_file)
            .map_err(|e| format!("读取 CodeBuddy CLI 登录态失败: {e}"))?;
        let is_cn = secret.to_ascii_lowercase().contains("codebuddy.cn");
        if is_cn {
            let payload = crate::modules::codebuddy_cn_account::parse_client_session(&secret)?;
            let acc = crate::modules::codebuddy_cn_account::upsert_account(payload)?;
            return Ok(format!("已从 CodeBuddy CLI 导入 CN 账号：{}", acc.email));
        }
        let payload = crate::modules::codebuddy_account::parse_client_session(&secret)?;
        let acc = crate::modules::codebuddy_account::upsert_account(payload)?;
        return Ok(format!("已从 CodeBuddy CLI 导入国际版账号：{}", acc.email));
    }

    let roots = crate::modules::vscode_paths::vscode_data_root_candidates()?;
    for root in roots {
        let db = crate::modules::vscode_paths::vscode_state_db_path(&root);
        if !db.is_file() {
            continue;
        }
        let Ok(Some(secret)) = crate::modules::vscode_inject::read_vscode_ext_secret_storage_value(
            "tencent-cloud.coding-copilot",
            "Tencent-Cloud.coding-copilot.new.accessToken",
            Some(root.to_string_lossy().as_ref()),
        ) else {
            continue;
        };
        if region == "cn" {
            let payload = crate::modules::codebuddy_cn_account::parse_client_session(&secret)?;
            let acc = crate::modules::codebuddy_cn_account::upsert_account(payload)?;
            return Ok(format!("已从 VS Code 扩展导入 CodeBuddy CN 账号：{}", acc.email));
        }
        let payload = crate::modules::codebuddy_account::parse_client_session(&secret)?;
        let acc = crate::modules::codebuddy_account::upsert_account(payload)?;
        return Ok(format!("已从 VS Code 扩展导入 CodeBuddy 账号：{}", acc.email));
    }

    Err("未在 VS Code 扩展中找到有效的 CodeBuddy 登录会话。".to_string())
}
