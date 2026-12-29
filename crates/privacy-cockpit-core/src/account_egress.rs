//! Per-account egress IP policy storage inside Privacy Control.
//!
//! Security guarantees:
//! - Policies are stored atomically in `account_egress_policies.json` inside `app_privacy_dir()`.
//! - If a proxy URL contains embedded credentials (`scheme://user:pass@host:port`), credentials
//!   are stripped from the JSON manifest and stored encrypted via Windows DPAPI in the vault.
//! - Rejects unsupported SOCKS5 proxy URLs for Claude Code (`claude` / `claude_manager`).
//! - Normalizes platform aliases (`claude` <-> `claude_manager`, `github_copilot` <-> `github-copilot`).

use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::privacy_vault;

const EGRESS_MANIFEST_FILE: &str = "account_egress_policies.json";
const DEFAULT_VAULT_FILE: &str = "privacy_dpapi_vault.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountEgressPolicyRecord {
    pub account_key: String,
    pub platform_id: String,
    pub account_id: String,
    pub account_label: String,
    /// "standard" | "dedicated_egress"
    pub network_policy: String,
    pub use_custom_proxy: bool,
    pub proxy_url_masked: String,
    pub proxy_host_url: String,
    pub has_credentials: bool,
    #[serde(default)]
    pub secret_vault_key: Option<String>,
    #[serde(default)]
    pub last_tested_ip: Option<String>,
    #[serde(default)]
    pub last_tested_at: Option<i64>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveAccountEgressPolicyInput {
    pub platform_id: String,
    pub account_id: String,
    #[serde(default)]
    pub account_label: String,
    #[serde(default = "default_network_policy")]
    pub network_policy: String,
    #[serde(default)]
    pub use_custom_proxy: bool,
    #[serde(default)]
    pub proxy_url: String,
    #[serde(default)]
    pub last_tested_ip: Option<String>,
    #[serde(default)]
    pub last_tested_at: Option<i64>,
}

fn default_network_policy() -> String {
    "standard".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct AccountEgressManifest {
    version: u32,
    policies: Vec<AccountEgressPolicyRecord>,
}

pub fn normalize_platform_alias(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "claude" | "claude-code" | "claude_code" => "claude_manager".to_string(),
        "github_copilot" => "github-copilot".to_string(),
        other => other.to_string(),
    }
}

pub fn make_account_key(platform_id: &str, account_id: &str) -> String {
    format!("{}:{}", normalize_platform_alias(platform_id), account_id.trim())
}

fn is_socks_proxy_url(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.starts_with("socks://")
        || lower.starts_with("socks4://")
        || lower.starts_with("socks4a://")
        || lower.starts_with("socks5://")
        || lower.starts_with("socks5h://")
}

/// Masks credentials embedded in a proxy URL while keeping scheme/host/port legible.
/// Returns `(masked_display, scrubbed_without_creds, has_credentials)`.
pub fn mask_proxy_url(raw: &str) -> (String, String, bool) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return (String::new(), String::new(), false);
    }
    let Some((scheme, rest)) = trimmed.split_once("://") else {
        return (trimmed.to_string(), trimmed.to_string(), false);
    };
    let Some((_userinfo, host_part)) = rest.rsplit_once('@') else {
        return (trimmed.to_string(), trimmed.to_string(), false);
    };
    let scrubbed = format!("{scheme}://{host_part}");
    let masked = format!("{scheme}://••••:••••@{host_part}");
    (masked, scrubbed, true)
}

fn manifest_path_at(dir: &Path) -> PathBuf {
    dir.join(EGRESS_MANIFEST_FILE)
}

fn vault_path_at(dir: &Path) -> PathBuf {
    dir.join(DEFAULT_VAULT_FILE)
}

fn read_manifest_at(dir: &Path) -> Result<AccountEgressManifest, String> {
    let path = manifest_path_at(dir);
    if !path.exists() {
        return Ok(AccountEgressManifest {
            version: 1,
            policies: Vec::new(),
        });
    }
    let raw = fs::read_to_string(&path)
        .map_err(|e| format!("读取账号出口策略失败 {}: {e}", path.display()))?;
    serde_json::from_str::<AccountEgressManifest>(&raw)
        .map_err(|e| format!("账号出口策略格式损坏 {}: {e}", path.display()))
}

fn write_manifest_at(dir: &Path, manifest: &AccountEgressManifest) -> Result<(), String> {
    fs::create_dir_all(dir)
        .map_err(|e| format!("创建隐私配置目录失败 {}: {e}", dir.display()))?;
    let bytes = serde_json::to_vec_pretty(manifest)
        .map_err(|e| format!("序列化账号出口策略失败: {e}"))?;
    privacy_vault::atomic_write_bytes(&manifest_path_at(dir), &bytes)
}

pub fn list_policies_at(dir: &Path) -> Result<Vec<AccountEgressPolicyRecord>, String> {
    Ok(read_manifest_at(dir)?.policies)
}

pub fn save_policy_at(
    dir: &Path,
    input: SaveAccountEgressPolicyInput,
) -> Result<AccountEgressPolicyRecord, String> {
    let platform_id = normalize_platform_alias(&input.platform_id);
    let account_id = input.account_id.trim().to_string();
    if platform_id.is_empty() || account_id.is_empty() {
        return Err("平台标识与账号 ID 不能为空".to_string());
    }

    let trimmed_url = input.proxy_url.trim().to_string();
    if input.use_custom_proxy && !trimmed_url.is_empty() {
        if platform_id == "claude_manager" && is_socks_proxy_url(&trimmed_url) {
            return Err(
                "Claude Code 不支持 SOCKS5 代理，请改用 http:// 或 https:// 开头的代理地址。"
                    .to_string(),
            );
        }
    }

    let key = make_account_key(&platform_id, &account_id);
    let mut manifest = read_manifest_at(dir)?;
    let existing_idx = manifest
        .policies
        .iter()
        .position(|p| p.account_key == key);

    let (masked, scrubbed, has_creds) = mask_proxy_url(&trimmed_url);
    let now = Utc::now().timestamp_millis();

    let mut secret_vault_key = existing_idx
        .and_then(|idx| manifest.policies[idx].secret_vault_key.clone());

    if has_creds {
        let vkey = format!("egress_proxy::{key}");
        privacy_vault::store_secret_at(&vault_path_at(dir), &vkey, &trimmed_url)?;
        secret_vault_key = Some(vkey);
    } else if !trimmed_url.is_empty() || !input.use_custom_proxy {
        if let Some(old_key) = secret_vault_key.take() {
            let _ = privacy_vault::delete_secret_at(&vault_path_at(dir), &old_key);
        }
    }

    let record = AccountEgressPolicyRecord {
        account_key: key.clone(),
        platform_id,
        account_id,
        account_label: if input.account_label.trim().is_empty() {
            existing_idx
                .map(|i| manifest.policies[i].account_label.clone())
                .unwrap_or_default()
        } else {
            input.account_label.trim().to_string()
        },
        network_policy: if input.network_policy == "dedicated_egress" {
            "dedicated_egress".to_string()
        } else {
            "standard".to_string()
        },
        use_custom_proxy: input.use_custom_proxy,
        proxy_url_masked: masked,
        proxy_host_url: scrubbed,
        has_credentials: has_creds,
        secret_vault_key,
        last_tested_ip: input
            .last_tested_ip
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        last_tested_at: input.last_tested_at,
        updated_at: now,
    };

    if let Some(idx) = existing_idx {
        manifest.policies[idx] = record.clone();
    } else {
        manifest.policies.push(record.clone());
    }
    write_manifest_at(dir, &manifest)?;
    Ok(record)
}

pub fn delete_policy_at(
    dir: &Path,
    platform_id: &str,
    account_id: &str,
) -> Result<bool, String> {
    let key = make_account_key(platform_id, account_id);
    let mut manifest = read_manifest_at(dir)?;
    let Some(idx) = manifest.policies.iter().position(|p| p.account_key == key) else {
        return Ok(false);
    };
    let removed = manifest.policies.remove(idx);
    if let Some(vkey) = removed.secret_vault_key {
        let _ = privacy_vault::delete_secret_at(&vault_path_at(dir), &vkey);
    }
    write_manifest_at(dir, &manifest)?;
    Ok(true)
}

/// Resolves the effective decrypted proxy URL configured inside Privacy Control
/// for `(platform_id, account_id)`. Returns `None` if no custom proxy is enabled.
pub fn resolve_effective_proxy_url_at(
    dir: &Path,
    platform_id: &str,
    account_id: &str,
) -> Option<String> {
    let key = make_account_key(platform_id, account_id);
    let manifest = read_manifest_at(dir).ok()?;
    let rec = manifest.policies.iter().find(|p| p.account_key == key)?;
    if !rec.use_custom_proxy {
        return None;
    }
    if rec.has_credentials {
        if let Some(vkey) = rec.secret_vault_key.as_deref() {
            return privacy_vault::read_secret_at(&vault_path_at(dir), vkey)
                .ok()
                .flatten()
                .filter(|s| !s.trim().is_empty());
        }
        return None;
    }
    let url = rec.proxy_host_url.trim();
    if url.is_empty() {
        None
    } else {
        Some(url.to_string())
    }
}

pub fn list_policies() -> Result<Vec<AccountEgressPolicyRecord>, String> {
    let dir = privacy_vault::app_privacy_dir()?;
    list_policies_at(&dir)
}

pub fn save_policy(
    input: SaveAccountEgressPolicyInput,
) -> Result<AccountEgressPolicyRecord, String> {
    let dir = privacy_vault::app_privacy_dir()?;
    save_policy_at(&dir, input)
}

pub fn delete_policy(platform_id: &str, account_id: &str) -> Result<bool, String> {
    let dir = privacy_vault::app_privacy_dir()?;
    delete_policy_at(&dir, platform_id, account_id)
}

pub fn resolve_effective_proxy_url(platform_id: &str, account_id: &str) -> Option<String> {
    let dir = privacy_vault::app_privacy_dir().ok()?;
    resolve_effective_proxy_url_at(&dir, platform_id, account_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn save_list_delete_roundtrip_and_platform_alias() {
        let dir = tempfile::tempdir().unwrap();
        let saved = save_policy_at(
            dir.path(),
            SaveAccountEgressPolicyInput {
                platform_id: "claude".into(),
                account_id: "acc-1".into(),
                account_label: "Main Claude".into(),
                network_policy: "dedicated_egress".into(),
                use_custom_proxy: true,
                proxy_url: "http://127.0.0.1:7890".into(),
                last_tested_ip: Some("203.0.113.10".into()),
                last_tested_at: Some(1_700_000_000_000),
            },
        )
        .unwrap();
        assert_eq!(saved.platform_id, "claude_manager");
        assert_eq!(saved.account_key, "claude_manager:acc-1");
        assert_eq!(saved.proxy_host_url, "http://127.0.0.1:7890");
        assert!(!saved.has_credentials);

        // Both alias spellings resolve to the same effective URL.
        assert_eq!(
            resolve_effective_proxy_url_at(dir.path(), "claude", "acc-1").as_deref(),
            Some("http://127.0.0.1:7890")
        );
        assert_eq!(
            resolve_effective_proxy_url_at(dir.path(), "claude_manager", "acc-1").as_deref(),
            Some("http://127.0.0.1:7890")
        );

        let all = list_policies_at(dir.path()).unwrap();
        assert_eq!(all.len(), 1);

        assert!(delete_policy_at(dir.path(), "claude_manager", "acc-1").unwrap());
        assert!(list_policies_at(dir.path()).unwrap().is_empty());
        assert_eq!(
            resolve_effective_proxy_url_at(dir.path(), "claude_manager", "acc-1"),
            None
        );
    }

    #[test]
    fn rejects_socks5_for_claude() {
        let dir = tempfile::tempdir().unwrap();
        let err = save_policy_at(
            dir.path(),
            SaveAccountEgressPolicyInput {
                platform_id: "claude_manager".into(),
                account_id: "c1".into(),
                account_label: "Claude".into(),
                network_policy: "dedicated_egress".into(),
                use_custom_proxy: true,
                proxy_url: "socks5://127.0.0.1:1080".into(),
                last_tested_ip: None,
                last_tested_at: None,
            },
        )
        .unwrap_err();
        assert!(err.contains("SOCKS5"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn embedded_proxy_credentials_are_dpapi_encrypted_and_never_plaintext_in_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let secret_pass = "synth-proxy-secret-999";
        let raw_url = format!("http://alice:{secret_pass}@127.0.0.1:7890");
        let saved = save_policy_at(
            dir.path(),
            SaveAccountEgressPolicyInput {
                platform_id: "codex".into(),
                account_id: "cx-1".into(),
                account_label: "Codex".into(),
                network_policy: "dedicated_egress".into(),
                use_custom_proxy: true,
                proxy_url: raw_url.clone(),
                last_tested_ip: None,
                last_tested_at: None,
            },
        )
        .unwrap();
        assert!(saved.has_credentials);
        assert!(!saved.proxy_url_masked.contains(secret_pass));
        assert!(!saved.proxy_host_url.contains(secret_pass));

        let manifest_raw = fs::read_to_string(manifest_path_at(dir.path())).unwrap();
        assert!(!manifest_raw.contains(secret_pass));
        let vault_raw = fs::read_to_string(vault_path_at(dir.path())).unwrap();
        assert!(!vault_raw.contains(secret_pass));

        assert_eq!(
            resolve_effective_proxy_url_at(dir.path(), "codex", "cx-1").as_deref(),
            Some(raw_url.as_str())
        );
    }
}
