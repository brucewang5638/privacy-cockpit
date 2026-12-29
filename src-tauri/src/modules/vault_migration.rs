//! Privacy-safe local tool discovery and authorized migration (CC Switch / agy-tools)
//! plus DPAPI-backed custom provider storage.
//!
//! Security & privacy guarantees:
//! 1. Discovery (`discover_local_tools_at`) ONLY checks filesystem existence (`Path::exists()`).
//!    It NEVER opens SQLite databases, NEVER reads SecretStorage, and NEVER reads tokens.
//! 2. CC Switch SQL export parsing is a static pure-Rust parser that extracts ONLY
//!    `INSERT INTO providers (...) VALUES (...)` statements. It NEVER executes external SQL.
//! 3. CC Switch SQLite reading opens strictly with `SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_NO_MUTEX`
//!    and runs only a fixed read-only `SELECT` on the `providers` table.
//! 4. Preview responses NEVER return plaintext API keys or tokens — only masked hints.
//! 5. Imported custom providers default to `active: false` and NEVER trigger outbound probes.
//! 6. When `authorize_api_keys` is true, API keys are stored encrypted via Windows DPAPI
//!    (`privacy_vault::store_secret_at`) and never written in plaintext to the manifest.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use chrono::Utc;
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::modules::privacy_vault;

const PROVIDERS_MANIFEST_FILE: &str = "songsong_custom_providers.json";
const DEFAULT_VAULT_FILE: &str = "privacy_dpapi_vault.json";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredToolSource {
    pub id: String,
    pub name: String,
    /// "migration_tool" | "desktop_app" | "cli" | "ide_extension"
    pub category: String,
    #[serde(default)]
    pub platform_id: Option<String>,
    /// "cc_switch" | "agy_tools" | "local_import" | "extension_sync" | "oauth_only"
    pub import_action: String,
    pub detected: bool,
    pub detected_paths: Vec<String>,
    pub supports_accounts: bool,
    pub supports_providers: bool,
    pub description: String,
    pub auth_note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExistingProviderRef {
    pub id: String,
    pub platform_id: String,
    pub name: String,
    pub base_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExistingAccountRef {
    pub id: String,
    pub platform_id: String,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub org_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomProviderRecord {
    pub id: String,
    pub platform_id: String,
    pub name: String,
    pub base_url: String,
    #[serde(default)]
    pub default_model: String,
    #[serde(default)]
    pub model_mapping: BTreeMap<String, String>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub website_url: Option<String>,
    #[serde(default)]
    pub source: String, // "manual" | "cc_switch"
    #[serde(default)]
    pub source_id: Option<String>,
    #[serde(default)]
    pub api_key_masked: Option<String>,
    #[serde(default)]
    pub has_api_key_stored: bool,
    #[serde(default)]
    pub secret_vault_key: Option<String>,
    #[serde(default)]
    pub active: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct CustomProviderManifest {
    version: u32,
    providers: Vec<CustomProviderRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CcSwitchProviderCandidate {
    pub id: String,
    pub app_type: String,
    pub platform_id: String,
    pub name: String,
    pub base_url: String,
    pub default_model: String,
    pub model_mapping: BTreeMap<String, String>,
    pub notes: String,
    pub website_url: Option<String>,
    pub has_api_key: bool,
    pub api_key_masked: Option<String>,
    pub status: String, // "new" | "duplicate" | "conflict"
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationAccountCandidate {
    pub id: String,
    pub platform_id: String,
    pub label: String,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub org_id: Option<String>,
    #[serde(default)]
    pub plan_label: Option<String>,
    pub source: String,
    pub status: String, // "new" | "duplicate" | "conflict" | "needs_auth"
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CcSwitchPreviewResult {
    pub source_label: String,
    pub source_kind: String, // "sql_export" | "sqlite_db" | "directory" | "missing"
    pub providers: Vec<CcSwitchProviderCandidate>,
    pub accounts: Vec<MigrationAccountCandidate>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgyToolsPreviewResult {
    pub source_label: String,
    pub detected: bool,
    pub accounts: Vec<MigrationAccountCandidate>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MigrationItemResult {
    pub id: String,
    pub kind: String, // "provider" | "account"
    pub platform_id: String,
    pub name: String,
    pub status: String, // "succeeded" | "existing" | "needs_auth" | "failed"
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VaultMigrationReport {
    pub source: String,
    pub succeeded: usize,
    pub existing: usize,
    pub needs_auth: usize,
    pub failed: usize,
    pub imported_accounts: usize,
    pub imported_providers: usize,
    pub items: Vec<MigrationItemResult>,
    pub providers: Vec<CustomProviderRecord>,
}

#[derive(Debug, Clone)]
struct ParsedProviderRow {
    id: String,
    app_type: String,
    name: String,
    settings_config: String,
    website_url: Option<String>,
    notes: String,
}

pub fn mask_secret(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "••••••••".to_string();
    }
    let prefix: String = chars[..4].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}••••{suffix}")
}

fn map_cc_switch_app_type(app_type: &str) -> String {
    match app_type.trim().to_ascii_lowercase().as_str() {
        "claude" | "claude-code" | "claude_code" | "claude_manager" => "claude_manager".to_string(),
        "codex" | "openai" => "codex".to_string(),
        "gemini" | "gemini-cli" | "gemini_desktop" => "gemini_desktop".to_string(),
        _ => "codex".to_string(),
    }
}

fn normalize_url(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_ascii_lowercase()
}

fn extract_provider_fields_from_config(
    settings_config: &str,
) -> (String, String, BTreeMap<String, String>, Option<String>) {
    let Ok(val) = serde_json::from_str::<Value>(settings_config) else {
        return (String::new(), String::new(), BTreeMap::new(), None);
    };

    let mut base_url = String::new();
    let mut default_model = String::new();
    let mut mapping = BTreeMap::new();
    let mut api_key: Option<String> = None;

    let read_from_obj = |obj: &serde_json::Map<String, Value>,
                         base_url: &mut String,
                         default_model: &mut String,
                         mapping: &mut BTreeMap<String, String>,
                         api_key: &mut Option<String>| {
        for k in [
            "ANTHROPIC_BASE_URL",
            "OPENAI_BASE_URL",
            "GEMINI_API_BASE",
            "base_url",
            "baseURL",
            "baseUrl",
            "api_base",
        ] {
            if base_url.is_empty() {
                if let Some(s) = obj.get(k).and_then(Value::as_str) {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        *base_url = trimmed.to_string();
                    }
                }
            }
        }
        for k in ["ANTHROPIC_MODEL", "OPENAI_MODEL", "model", "defaultModel"] {
            if default_model.is_empty() {
                if let Some(s) = obj.get(k).and_then(Value::as_str) {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        *default_model = trimmed.to_string();
                    }
                }
            }
        }
        for (src, alias) in [
            ("ANTHROPIC_DEFAULT_HAIKU_MODEL", "haiku"),
            ("ANTHROPIC_DEFAULT_SONNET_MODEL", "sonnet"),
            ("ANTHROPIC_DEFAULT_OPUS_MODEL", "opus"),
            ("ANTHROPIC_SMALL_FAST_MODEL", "fast"),
        ] {
            if let Some(s) = obj.get(src).and_then(Value::as_str) {
                let trimmed = s.trim();
                if !trimmed.is_empty() {
                    mapping.insert(alias.to_string(), trimmed.to_string());
                }
            }
        }
        for k in [
            "ANTHROPIC_AUTH_TOKEN",
            "ANTHROPIC_API_KEY",
            "OPENAI_API_KEY",
            "GEMINI_API_KEY",
            "apiKey",
            "api_key",
            "token",
        ] {
            if api_key.is_none() {
                if let Some(s) = obj.get(k).and_then(Value::as_str) {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        *api_key = Some(trimmed.to_string());
                    }
                }
            }
        }
    };

    if let Some(obj) = val.as_object() {
        if let Some(env_obj) = obj.get("env").and_then(Value::as_object) {
            read_from_obj(
                env_obj,
                &mut base_url,
                &mut default_model,
                &mut mapping,
                &mut api_key,
            );
        }
        if let Some(auth_obj) = obj.get("auth").and_then(Value::as_object) {
            read_from_obj(
                auth_obj,
                &mut base_url,
                &mut default_model,
                &mut mapping,
                &mut api_key,
            );
        }
        read_from_obj(
            obj,
            &mut base_url,
            &mut default_model,
            &mut mapping,
            &mut api_key,
        );
        // Codex TOML-in-config string fallback
        if let Some(config_toml) = obj.get("config").and_then(Value::as_str) {
            for line in config_toml.lines() {
                let trimmed = line.trim();
                if base_url.is_empty() && trimmed.starts_with("base_url") {
                    if let Some(v) = trimmed.split_once('=').map(|x| x.1.trim().trim_matches('"')) {
                        if !v.is_empty() {
                            base_url = v.to_string();
                        }
                    }
                }
                if default_model.is_empty() && trimmed.starts_with("model") && !trimmed.starts_with("model_") {
                    if let Some(v) = trimmed.split_once('=').map(|x| x.1.trim().trim_matches('"')) {
                        if !v.is_empty() {
                            default_model = v.to_string();
                        }
                    }
                }
            }
        }
    }

    (base_url, default_model, mapping, api_key)
}

fn manifest_path_at(dir: &Path) -> PathBuf {
    dir.join(PROVIDERS_MANIFEST_FILE)
}

fn vault_path_at(dir: &Path) -> PathBuf {
    dir.join(DEFAULT_VAULT_FILE)
}

fn read_manifest_at(dir: &Path) -> Result<CustomProviderManifest, String> {
    let path = manifest_path_at(dir);
    if !path.exists() {
        return Ok(CustomProviderManifest {
            version: 1,
            providers: Vec::new(),
        });
    }
    let raw = fs::read_to_string(&path)
        .map_err(|e| format!("读取自定义供应商配置失败 {}: {e}", path.display()))?;
    serde_json::from_str::<CustomProviderManifest>(&raw)
        .map_err(|e| format!("自定义供应商配置格式损坏 {}: {e}", path.display()))
}

fn write_manifest_at(dir: &Path, manifest: &CustomProviderManifest) -> Result<(), String> {
    fs::create_dir_all(dir)
        .map_err(|e| format!("创建数据目录失败 {}: {e}", dir.display()))?;
    let json = serde_json::to_vec_pretty(manifest)
        .map_err(|e| format!("序列化自定义供应商配置失败: {e}"))?;
    privacy_vault::atomic_write_bytes(&manifest_path_at(dir), &json)
}

pub fn list_custom_providers_at(dir: &Path) -> Result<Vec<CustomProviderRecord>, String> {
    Ok(read_manifest_at(dir)?.providers)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveCustomProviderInput {
    pub id: Option<String>,
    pub platform_id: String,
    pub name: String,
    pub base_url: String,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub default_model: String,
    #[serde(default)]
    pub model_mapping: BTreeMap<String, String>,
    #[serde(default)]
    pub notes: String,
}

pub fn save_custom_provider_at(
    dir: &Path,
    input: SaveCustomProviderInput,
) -> Result<CustomProviderRecord, String> {
    let name = input.name.trim().to_string();
    let base_url = input.base_url.trim().to_string();
    if name.is_empty() || base_url.is_empty() {
        return Err("供应商名称与接口地址不能为空".to_string());
    }
    let mut manifest = read_manifest_at(dir)?;
    let id = input
        .id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("prov-{}", uuid::Uuid::new_v4()));
    let now = Utc::now().timestamp_millis();

    let existing_idx = manifest.providers.iter().position(|p| p.id == id);
    let mut record = if let Some(idx) = existing_idx {
        let mut cur = manifest.providers[idx].clone();
        cur.platform_id = input.platform_id.trim().to_string();
        cur.name = name;
        cur.base_url = base_url;
        cur.default_model = input.default_model.trim().to_string();
        cur.model_mapping = input.model_mapping;
        cur.notes = input.notes.trim().to_string();
        cur.updated_at = now;
        cur
    } else {
        CustomProviderRecord {
            id: id.clone(),
            platform_id: input.platform_id.trim().to_string(),
            name,
            base_url,
            default_model: input.default_model.trim().to_string(),
            model_mapping: input.model_mapping,
            notes: input.notes.trim().to_string(),
            website_url: None,
            source: "manual".to_string(),
            source_id: None,
            api_key_masked: None,
            has_api_key_stored: false,
            secret_vault_key: None,
            active: false,
            updated_at: now,
        }
    };

    if let Some(raw_key) = input.api_key {
        let trimmed = raw_key.trim();
        if !trimmed.is_empty() {
            let vkey = format!("provider_key::{id}");
            privacy_vault::store_secret_at(&vault_path_at(dir), &vkey, trimmed)?;
            record.secret_vault_key = Some(vkey);
            record.api_key_masked = Some(mask_secret(trimmed));
            record.has_api_key_stored = true;
        }
    }

    if let Some(idx) = existing_idx {
        manifest.providers[idx] = record.clone();
    } else {
        manifest.providers.insert(0, record.clone());
    }
    write_manifest_at(dir, &manifest)?;
    Ok(record)
}

pub fn delete_custom_provider_at(dir: &Path, id: &str) -> Result<bool, String> {
    let mut manifest = read_manifest_at(dir)?;
    let Some(idx) = manifest.providers.iter().position(|p| p.id == id) else {
        return Ok(false);
    };
    let removed = manifest.providers.remove(idx);
    if let Some(vkey) = removed.secret_vault_key {
        let _ = privacy_vault::delete_secret_at(&vault_path_at(dir), &vkey);
    }
    write_manifest_at(dir, &manifest)?;
    Ok(true)
}

pub fn set_active_custom_provider_at(
    dir: &Path,
    platform_id: &str,
    id: &str,
) -> Result<Vec<CustomProviderRecord>, String> {
    let mut manifest = read_manifest_at(dir)?;
    for p in manifest.providers.iter_mut() {
        if p.platform_id == platform_id {
            p.active = p.id == id;
        }
    }
    write_manifest_at(dir, &manifest)?;
    Ok(manifest.providers)
}

// ==================== Step 1: Existence-Only Tool Discovery ====================

pub fn discover_local_tools_at(
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
) -> Vec<DiscoveredToolSource> {
    let existing_paths = |candidates: Vec<PathBuf>| -> Vec<String> {
        candidates
            .into_iter()
            .filter(|p| p.exists())
            .map(|p| p.to_string_lossy().to_string())
            .collect()
    };

    let mut out = Vec::new();

    // 1. Third-party migration tools
    let mut cc_paths = vec![home.join(".cc-switch")];
    if let Some(r) = roaming {
        cc_paths.push(r.join("com.ccswitch.desktop"));
    }
    if let Some(l) = local_app {
        cc_paths.push(l.join("com.ccswitch.desktop"));
    }
    let cc_found = existing_paths(cc_paths);
    out.push(DiscoveredToolSource {
        id: "cc_switch".to_string(),
        name: "CC Switch".to_string(),
        category: "migration_tool".to_string(),
        platform_id: None,
        import_action: "cc_switch".to_string(),
        detected: !cc_found.is_empty(),
        detected_paths: cc_found,
        supports_accounts: true,
        supports_providers: true,
        description: "可迁移自定义模型供应商（名称 / Base URL / 模型映射 / 授权后 DPAPI 保存 Key）与官方账号身份提示。".to_string(),
        auth_note: "不会执行外部 SQL，也不会自动启用新供应商或发送探测请求。".to_string(),
    });

    let mut agy_paths = vec![home.join(".antigravity_tools")];
    if let Some(r) = roaming {
        agy_paths.push(r.join("com.lbjlaq.antigravity-tools"));
    }
    if let Some(l) = local_app {
        agy_paths.push(l.join("com.lbjlaq.antigravity-tools"));
    }
    let agy_found = existing_paths(agy_paths);
    out.push(DiscoveredToolSource {
        id: "agy_tools".to_string(),
        name: "Antigravity Tools (agy-tools)".to_string(),
        category: "migration_tool".to_string(),
        platform_id: Some("antigravity".to_string()),
        import_action: "agy_tools".to_string(),
        detected: !agy_found.is_empty(),
        detected_paths: agy_found,
        supports_accounts: true,
        supports_providers: false,
        description: "可预览并迁移 ~/.antigravity_tools/ 中已有的账号身份与受支持的授权配置。".to_string(),
        auth_note: "仅在你点击授权预览后才读取索引，不自动复制失效会话。".to_string(),
    });

    // Helper specs: (id, name, category, platform_id, import_action, paths)
    let mut specs: Vec<(&str, &str, &str, &str, &str, Vec<PathBuf>)> = vec![
        // 2. Desktop Apps
        (
            "codex_app",
            "Codex App",
            "desktop_app",
            "codex",
            "local_import",
            vec![
                roaming.map(|p| p.join("Codex")).unwrap_or_default(),
                local_app.map(|p| p.join("Codex")).unwrap_or_default(),
            ],
        ),
        (
            "claude_desktop",
            "Claude Desktop",
            "desktop_app",
            "claude_manager",
            "local_import",
            vec![
                roaming.map(|p| p.join("Claude")).unwrap_or_default(),
                local_app.map(|p| p.join("Claude")).unwrap_or_default(),
            ],
        ),
        (
            "antigravity_app",
            "Antigravity App",
            "desktop_app",
            "antigravity",
            "local_import",
            vec![
                roaming.map(|p| p.join("Antigravity")).unwrap_or_default(),
                local_app.map(|p| p.join("antigravity")).unwrap_or_default(),
            ],
        ),
        (
            "antigravity_ide",
            "Antigravity IDE",
            "desktop_app",
            "antigravity_ide",
            "local_import",
            vec![roaming.map(|p| p.join("Antigravity IDE")).unwrap_or_default()],
        ),
        (
            "cursor",
            "Cursor",
            "desktop_app",
            "cursor",
            "local_import",
            vec![
                roaming.map(|p| p.join("Cursor")).unwrap_or_default(),
                local_app.map(|p| p.join("cursor-agent")).unwrap_or_default(),
            ],
        ),
        (
            "windsurf",
            "Windsurf",
            "desktop_app",
            "windsurf",
            "local_import",
            vec![
                roaming.map(|p| p.join("Windsurf")).unwrap_or_default(),
                home.join(".codeium").join("windsurf"),
            ],
        ),
        (
            "kiro",
            "Kiro",
            "desktop_app",
            "kiro",
            "local_import",
            vec![
                roaming.map(|p| p.join("Kiro")).unwrap_or_default(),
                home.join(".aws").join("sso").join("cache"),
            ],
        ),
        (
            "gemini_desktop",
            "Gemini Desktop",
            "desktop_app",
            "gemini_desktop",
            "oauth_only",
            vec![
                home.join(".gemini"),
                roaming.map(|p| p.join("Gemini")).unwrap_or_default(),
            ],
        ),
        (
            "trae",
            "Trae",
            "desktop_app",
            "trae",
            "local_import",
            vec![roaming.map(|p| p.join("Trae")).unwrap_or_default()],
        ),
        (
            "codebuddy",
            "CodeBuddy",
            "desktop_app",
            "codebuddy",
            "local_import",
            vec![roaming.map(|p| p.join("CodeBuddy")).unwrap_or_default()],
        ),
        (
            "workbuddy",
            "WorkBuddy",
            "desktop_app",
            "workbuddy",
            "local_import",
            vec![roaming.map(|p| p.join("WorkBuddy")).unwrap_or_default()],
        ),
        (
            "qoder",
            "Qoder",
            "desktop_app",
            "qoder",
            "local_import",
            vec![roaming.map(|p| p.join("Qoder")).unwrap_or_default()],
        ),
        (
            "zed",
            "Zed",
            "desktop_app",
            "zed",
            "local_import",
            vec![
                local_app.map(|p| p.join("Zed")).unwrap_or_default(),
                roaming.map(|p| p.join("Zed")).unwrap_or_default(),
            ],
        ),
        (
            "zcode",
            "ZCode",
            "desktop_app",
            "zcode",
            "local_import",
            vec![roaming.map(|p| p.join("ZCode")).unwrap_or_default()],
        ),
        // 3. CLI tools
        (
            "codex_cli",
            "Codex CLI (~/.codex)",
            "cli",
            "codex",
            "local_import",
            vec![home.join(".codex")],
        ),
        (
            "claude_cli",
            "Claude Code CLI (~/.claude)",
            "cli",
            "claude_manager",
            "local_import",
            vec![home.join(".claude"), home.join(".claude.json")],
        ),
        (
            "antigravity_cli",
            "Antigravity CLI (agy)",
            "cli",
            "antigravity",
            "local_import",
            vec![local_app.map(|p| p.join("agy")).unwrap_or_default()],
        ),
        (
            "copilot_cli",
            "GitHub Copilot CLI (~/.copilot)",
            "cli",
            "github-copilot",
            "local_import",
            vec![home.join(".copilot")],
        ),
        // 4. IDE Extensions / Plugins
        (
            "antigravity_ext",
            "Antigravity VS Code 扩展",
            "ide_extension",
            "antigravity",
            "extension_sync",
            vec![
                roaming.map(|p| p.join("Code").join("User").join("globalStorage")).unwrap_or_default(),
                roaming.map(|p| p.join("Antigravity IDE").join("User").join("globalStorage")).unwrap_or_default(),
            ],
        ),
        (
            "copilot_ext",
            "GitHub Copilot VS Code 插件",
            "ide_extension",
            "github-copilot",
            "local_import",
            vec![roaming.map(|p| p.join("Code")).unwrap_or_default()],
        ),
    ];

    for (id, name, category, platform_id, import_action, raw_paths) in specs.drain(..) {
        let filtered: Vec<PathBuf> = raw_paths
            .into_iter()
            .filter(|p| !p.as_os_str().is_empty())
            .collect();
        let found = existing_paths(filtered);
        let desc = match import_action {
            "extension_sync" => format!("从 {name} 授权同步已登录账号（点击勾选并确认后才会读取）。"),
            "oauth_only" => format!("{name} 需通过官方 OAuth 登录接入（当前 Windows 仅展示已同步状态）。"),
            _ => format!("通过官方支持的本机导入方式接入 {name} 账号。"),
        };
        out.push(DiscoveredToolSource {
            id: id.to_string(),
            name: name.to_string(),
            category: category.to_string(),
            platform_id: Some(platform_id.to_string()),
            import_action: import_action.to_string(),
            detected: !found.is_empty(),
            detected_paths: found,
            supports_accounts: true,
            supports_providers: false,
            description: desc,
            auth_note: "扫描阶段仅检测路径存在，不读取任何凭据内容。".to_string(),
        });
    }

    out
}

pub fn discover_local_tools() -> Vec<DiscoveredToolSource> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let roaming = dirs::config_dir();
    let local_app = dirs::data_local_dir();
    discover_local_tools_at(&home, roaming.as_deref(), local_app.as_deref())
}

// ==================== Step 2 & 3: Safe Static SQL Parser + Read-Only SQLite ====================

fn split_sql_top_level(input: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut cur = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if in_single {
            cur.push(ch);
            if ch == '\'' {
                if i + 1 < chars.len() && chars[i + 1] == '\'' {
                    cur.push('\'');
                    i += 1;
                } else {
                    in_single = false;
                }
            }
        } else if in_double {
            cur.push(ch);
            if ch == '"' {
                if i + 1 < chars.len() && chars[i + 1] == '"' {
                    cur.push('"');
                    i += 1;
                } else {
                    in_double = false;
                }
            }
        } else if ch == '\'' {
            in_single = true;
            cur.push(ch);
        } else if ch == '"' {
            in_double = true;
            cur.push(ch);
        } else if ch == ',' {
            parts.push(cur.trim().to_string());
            cur.clear();
        } else {
            cur.push(ch);
        }
        i += 1;
    }
    if !cur.trim().is_empty() {
        parts.push(cur.trim().to_string());
    }
    parts
}

fn unquote_sql_literal(token: &str) -> String {
    let t = token.trim();
    if t.eq_ignore_ascii_case("null") {
        return String::new();
    }
    if t.starts_with('\'') && t.ends_with('\'') && t.len() >= 2 {
        return t[1..t.len() - 1].replace("''", "'");
    }
    if t.starts_with('"') && t.ends_with('"') && t.len() >= 2 {
        return t[1..t.len() - 1].replace("\"\"", "\"");
    }
    t.to_string()
}

fn unquote_sql_ident(token: &str) -> String {
    token
        .trim()
        .trim_matches(|c| c == '"' || c == '`' || c == '[' || c == ']')
        .to_ascii_lowercase()
}

fn find_matching_paren(chars: &[char], open_idx: usize) -> Option<usize> {
    let mut depth = 0i32;
    let mut in_single = false;
    let mut in_double = false;
    let mut i = open_idx;
    while i < chars.len() {
        let ch = chars[i];
        if in_single {
            if ch == '\'' {
                if i + 1 < chars.len() && chars[i + 1] == '\'' {
                    i += 1;
                } else {
                    in_single = false;
                }
            }
        } else if in_double {
            if ch == '"' {
                if i + 1 < chars.len() && chars[i + 1] == '"' {
                    i += 1;
                } else {
                    in_double = false;
                }
            }
        } else if ch == '\'' {
            in_single = true;
        } else if ch == '"' {
            in_double = true;
        } else if ch == '(' {
            depth += 1;
        } else if ch == ')' {
            depth -= 1;
            if depth == 0 {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

/// Pure-Rust static parser for CC Switch SQL export files.
/// Extracts ONLY `INSERT INTO providers (...) VALUES (...)` rows without executing SQL.
fn parse_cc_switch_sql_export(sql_text: &str) -> (Vec<ParsedProviderRow>, usize) {
    let mut rows = Vec::new();
    let mut ignored_statements = 0usize;

    // Split on top-level semicolons outside quotes
    let mut statements = Vec::new();
    let mut cur = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let chars: Vec<char> = sql_text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if in_single {
            cur.push(ch);
            if ch == '\'' {
                if i + 1 < chars.len() && chars[i + 1] == '\'' {
                    cur.push('\'');
                    i += 1;
                } else {
                    in_single = false;
                }
            }
        } else if in_double {
            cur.push(ch);
            if ch == '"' {
                if i + 1 < chars.len() && chars[i + 1] == '"' {
                    cur.push('"');
                    i += 1;
                } else {
                    in_double = false;
                }
            }
        } else if ch == '\'' {
            in_single = true;
            cur.push(ch);
        } else if ch == '"' {
            in_double = true;
            cur.push(ch);
        } else if ch == ';' {
            let trimmed = cur.trim();
            if !trimmed.is_empty() {
                statements.push(trimmed.to_string());
            }
            cur.clear();
        } else {
            cur.push(ch);
        }
        i += 1;
    }
    if !cur.trim().is_empty() {
        statements.push(cur.trim().to_string());
    }

    for stmt in statements {
        let clean = stmt
            .lines()
            .filter(|l| !l.trim_start().starts_with("--"))
            .collect::<Vec<_>>()
            .join(" ");
        let lower = clean.to_ascii_lowercase();
        let is_provider_insert = (lower.starts_with("insert into providers")
            || lower.starts_with("insert into \"providers\"")
            || lower.starts_with("insert or replace into providers")
            || lower.starts_with("insert or ignore into providers")
            || lower.starts_with("insert into `providers`"))
            && lower.contains("values");

        if !is_provider_insert {
            if !clean.trim().is_empty() {
                ignored_statements += 1;
            }
            continue;
        }

        let sc: Vec<char> = clean.chars().collect();
        let Some(first_open) = sc.iter().position(|&c| c == '(') else {
            continue;
        };
        let Some(first_close) = find_matching_paren(&sc, first_open) else {
            continue;
        };
        let cols_str: String = sc[first_open + 1..first_close].iter().collect();
        let cols: Vec<String> = split_sql_top_level(&cols_str)
            .into_iter()
            .map(|c| unquote_sql_ident(&c))
            .collect();

        let after_cols: String = sc[first_close + 1..].iter().collect();
        let after_lower = after_cols.to_ascii_lowercase();
        let Some(val_pos) = after_lower.find("values") else {
            continue;
        };
        let vals_slice = &after_cols[val_pos + 6..];
        let vc: Vec<char> = vals_slice.chars().collect();
        let Some(v_open) = vc.iter().position(|&c| c == '(') else {
            continue;
        };
        let Some(v_close) = find_matching_paren(&vc, v_open) else {
            continue;
        };
        let vals_str: String = vc[v_open + 1..v_close].iter().collect();
        let vals = split_sql_top_level(&vals_str);
        if vals.len() != cols.len() {
            continue;
        }

        let mut map = BTreeMap::new();
        for (c, v) in cols.into_iter().zip(vals.into_iter()) {
            map.insert(c, unquote_sql_literal(&v));
        }

        let id = map.remove("id").unwrap_or_default();
        let name = map.remove("name").unwrap_or_default();
        if id.trim().is_empty() || name.trim().is_empty() {
            continue;
        }
        rows.push(ParsedProviderRow {
            id,
            app_type: map.remove("app_type").unwrap_or_else(|| "codex".to_string()),
            name,
            settings_config: map.remove("settings_config").unwrap_or_default(),
            website_url: map.remove("website_url").filter(|s| !s.trim().is_empty()),
            notes: map.remove("notes").unwrap_or_default(),
        });
    }

    (rows, ignored_statements)
}

fn read_cc_switch_sqlite_providers(db_path: &Path) -> Result<Vec<ParsedProviderRow>, String> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| format!("只读打开 CC Switch 数据库失败 {}: {e}", db_path.display()))?;

    let mut stmt = conn
        .prepare(
            "SELECT id, app_type, name, settings_config, website_url, notes FROM providers ORDER BY COALESCE(sort_index, 999999), name",
        )
        .map_err(|e| format!("读取 providers 表结构失败: {e}"))?;

    let rows = stmt
        .query_map([], |row| {
            Ok(ParsedProviderRow {
                id: row.get::<_, String>(0)?,
                app_type: row.get::<_, String>(1).unwrap_or_else(|_| "codex".to_string()),
                name: row.get::<_, String>(2)?,
                settings_config: row.get::<_, String>(3).unwrap_or_default(),
                website_url: row.get::<_, Option<String>>(4).ok().flatten(),
                notes: row.get::<_, Option<String>>(5).ok().flatten().unwrap_or_default(),
            })
        })
        .map_err(|e| format!("查询 CC Switch 供应商失败: {e}"))?;

    let mut out = Vec::new();
    for r in rows {
        if let Ok(item) = r {
            out.push(item);
        }
    }
    Ok(out)
}

fn read_cc_switch_account_identities(
    cc_dir: &Path,
    existing_accounts: &[ExistingAccountRef],
) -> Vec<MigrationAccountCandidate> {
    let mut out = Vec::new();
    let seen_emails = |pid: &str, email: &str| {
        let lower = email.trim().to_ascii_lowercase();
        existing_accounts
            .iter()
            .any(|a| a.platform_id == pid && a.email.as_deref().map(|e| e.trim().to_ascii_lowercase()) == Some(lower.clone()))
    };

    // agy_accounts.json (identity metadata only, NEVER reads tokens!)
    let agy_file = cc_dir.join("agy_accounts.json");
    if agy_file.exists() {
        if let Ok(raw) = fs::read_to_string(&agy_file) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                let arr = val
                    .as_array()
                    .or_else(|| val.get("accounts").and_then(Value::as_array));
                if let Some(items) = arr {
                    for (idx, item) in items.iter().enumerate() {
                        let email = item
                            .get("email")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        if email.is_empty() {
                            continue;
                        }
                        let id = item
                            .get("id")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                            .unwrap_or_else(|| format!("cc-agy-{idx}"));
                        let dup = seen_emails("antigravity", &email);
                        out.push(MigrationAccountCandidate {
                            id,
                            platform_id: "antigravity".to_string(),
                            label: email.clone(),
                            email: Some(email),
                            org_id: item.get("project_id").and_then(Value::as_str).map(str::to_string),
                            plan_label: item.get("tier").or_else(|| item.get("plan")).and_then(Value::as_str).map(str::to_string),
                            source: "cc_switch".to_string(),
                            status: if dup { "duplicate".to_string() } else { "needs_auth".to_string() },
                            reason: if dup {
                                "账号库中已存在同平台同邮箱账号，将默认跳过。".to_string()
                            } else {
                                "为遵守安全边界，请通过官方 OAuth 重新授权接入，不直接复制外部缓存凭据。".to_string()
                            },
                        });
                    }
                }
            }
        }
    }

    // codex_oauth_auth.json (identity metadata only, NEVER reads tokens!)
    let codex_file = cc_dir.join("codex_oauth_auth.json");
    if codex_file.exists() {
        if let Ok(raw) = fs::read_to_string(&codex_file) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                let mut candidates = Vec::new();
                if let Some(arr) = val.as_array() {
                    candidates.extend(arr.iter());
                } else if let Some(arr) = val.get("accounts").and_then(Value::as_array) {
                    candidates.extend(arr.iter());
                } else if val.is_object() {
                    candidates.push(&val);
                }
                for (idx, item) in candidates.iter().enumerate() {
                    let email = item
                        .get("email")
                        .or_else(|| item.get("user").and_then(|u| u.get("email")))
                        .or_else(|| item.get("tokens").and_then(|t| t.get("email")))
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if email.is_empty() {
                        continue;
                    }
                    let id = item
                        .get("id")
                        .or_else(|| item.get("account_id"))
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("cc-codex-{idx}"));
                    let dup = seen_emails("codex", &email);
                    out.push(MigrationAccountCandidate {
                        id,
                        platform_id: "codex".to_string(),
                        label: email.clone(),
                        email: Some(email),
                        org_id: item.get("organization_id").and_then(Value::as_str).map(str::to_string),
                        plan_label: item.get("plan_type").and_then(Value::as_str).map(str::to_string),
                        source: "cc_switch".to_string(),
                        status: if dup { "duplicate".to_string() } else { "needs_auth".to_string() },
                        reason: if dup {
                            "账号库中已存在同平台同邮箱账号，将默认跳过。".to_string()
                        } else {
                            "请通过官方 OAuth 重新授权接入 Codex 账号，不直接复制外部登录缓存。".to_string()
                        },
                    });
                }
            }
        }
    }

    out
}

fn classify_provider_candidate(
    row: &ParsedProviderRow,
    existing_providers: &[ExistingProviderRef],
    manifest_providers: &[CustomProviderRecord],
) -> CcSwitchProviderCandidate {
    let platform_id = map_cc_switch_app_type(&row.app_type);
    let (base_url, default_model, model_mapping, api_key) =
        extract_provider_fields_from_config(&row.settings_config);
    let norm_url = normalize_url(&base_url);

    let same_source = manifest_providers
        .iter()
        .find(|p| p.source == "cc_switch" && p.source_id.as_deref() == Some(row.id.as_str()));
    let same_existing = existing_providers.iter().find(|p| {
        p.platform_id == platform_id
            && (p.id == row.id || (!norm_url.is_empty() && normalize_url(&p.base_url) == norm_url && p.name.eq_ignore_ascii_case(&row.name)))
    });
    let conflict_existing = existing_providers.iter().find(|p| {
        p.platform_id == platform_id
            && p.name.eq_ignore_ascii_case(&row.name)
            && !norm_url.is_empty()
            && normalize_url(&p.base_url) != norm_url
    });

    let (status, reason) = if same_source.is_some() || same_existing.is_some() {
        (
            "duplicate".to_string(),
            "已导入过相同供应商配置，默认跳过以保证幂等。".to_string(),
        )
    } else if conflict_existing.is_some() {
        (
            "conflict".to_string(),
            "存在同名但接口地址不同的供应商，请确认跳过或保留副本。".to_string(),
        )
    } else {
        (
            "new".to_string(),
            "可迁移（默认不自动启用，也不会向目标地址发探测请求）。".to_string(),
        )
    };

    CcSwitchProviderCandidate {
        id: row.id.clone(),
        app_type: row.app_type.clone(),
        platform_id,
        name: row.name.clone(),
        base_url,
        default_model,
        model_mapping,
        notes: row.notes.clone(),
        website_url: row.website_url.clone(),
        has_api_key: api_key.is_some(),
        api_key_masked: api_key.as_deref().map(mask_secret),
        status,
        reason,
    }
}

fn load_cc_switch_rows(
    file_path: Option<&Path>,
    default_cc_dir: &Path,
) -> Result<(String, String, Vec<ParsedProviderRow>, Vec<String>, Option<PathBuf>), String> {
    let mut warnings = Vec::new();
    if let Some(p) = file_path {
        if !p.exists() {
            return Err(format!("指定的文件不存在: {}", p.display()));
        }
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ext == "sql" {
            let text = fs::read_to_string(p)
                .map_err(|e| format!("读取 SQL 导出文件失败 {}: {e}", p.display()))?;
            let (rows, ignored) = parse_cc_switch_sql_export(&text);
            if ignored > 0 {
                warnings.push(format!(
                    "出于安全边界，已忽略 {ignored} 条非供应商静态语句（不会执行任何外部 SQL）。"
                ));
            }
            return Ok((
                p.to_string_lossy().to_string(),
                "sql_export".to_string(),
                rows,
                warnings,
                None,
            ));
        }
        let rows = read_cc_switch_sqlite_providers(p)?;
        return Ok((
            p.to_string_lossy().to_string(),
            "sqlite_db".to_string(),
            rows,
            warnings,
            None,
        ));
    }

    let db_path = default_cc_dir.join("cc-switch.db");
    if db_path.exists() {
        let rows = read_cc_switch_sqlite_providers(&db_path)?;
        return Ok((
            db_path.to_string_lossy().to_string(),
            "directory".to_string(),
            rows,
            warnings,
            Some(default_cc_dir.to_path_buf()),
        ));
    }

    Ok((
        default_cc_dir.to_string_lossy().to_string(),
        "missing".to_string(),
        Vec::new(),
        vec!["未找到 cc-switch.db，请选择官方导出的 .sql 备份文件或手动定位 .db 文件。".to_string()],
        Some(default_cc_dir.to_path_buf()),
    ))
}

pub fn preview_cc_switch_at(
    file_path: Option<&Path>,
    default_cc_dir: &Path,
    vault_dir: &Path,
    existing_providers: &[ExistingProviderRef],
    existing_accounts: &[ExistingAccountRef],
) -> Result<CcSwitchPreviewResult, String> {
    let (source_label, source_kind, rows, warnings, acct_dir) =
        load_cc_switch_rows(file_path, default_cc_dir)?;
    let manifest = read_manifest_at(vault_dir).unwrap_or_default();
    let providers = rows
        .iter()
        .map(|r| classify_provider_candidate(r, existing_providers, &manifest.providers))
        .collect();
    let accounts = acct_dir
        .filter(|d| d.exists())
        .map(|d| read_cc_switch_account_identities(&d, existing_accounts))
        .unwrap_or_default();

    Ok(CcSwitchPreviewResult {
        source_label,
        source_kind,
        providers,
        accounts,
        warnings,
    })
}

pub fn import_cc_switch_at(
    file_path: Option<&Path>,
    default_cc_dir: &Path,
    vault_dir: &Path,
    selected_provider_ids: &[String],
    selected_account_ids: &[String],
    authorize_api_keys: bool,
    conflict_strategy: &str, // "skip" | "keep_both"
    existing_providers: &[ExistingProviderRef],
    existing_accounts: &[ExistingAccountRef],
) -> Result<VaultMigrationReport, String> {
    let (_source_label, _source_kind, rows, _warnings, acct_dir) =
        load_cc_switch_rows(file_path, default_cc_dir)?;
    let mut manifest = read_manifest_at(vault_dir)?;
    let selected_prov_set: HashSet<&str> = selected_provider_ids.iter().map(String::as_str).collect();
    let selected_acct_set: HashSet<&str> = selected_account_ids.iter().map(String::as_str).collect();

    let mut report = VaultMigrationReport {
        source: "cc_switch".to_string(),
        succeeded: 0,
        existing: 0,
        needs_auth: 0,
        failed: 0,
        imported_accounts: 0,
        imported_providers: 0,
        items: Vec::new(),
        providers: Vec::new(),
    };

    let mut manifest_changed = false;
    let now = Utc::now().timestamp_millis();

    for row in rows {
        if !selected_prov_set.contains(row.id.as_str()) {
            continue;
        }
        let candidate = classify_provider_candidate(&row, existing_providers, &manifest.providers);
        if candidate.status == "duplicate" {
            report.existing += 1;
            report.items.push(MigrationItemResult {
                id: row.id,
                kind: "provider".to_string(),
                platform_id: candidate.platform_id,
                name: candidate.name,
                status: "existing".to_string(),
                message: "已存在相同配置，已幂等跳过。".to_string(),
            });
            continue;
        }
        if candidate.status == "conflict" && conflict_strategy != "keep_both" {
            report.existing += 1;
            report.items.push(MigrationItemResult {
                id: row.id,
                kind: "provider".to_string(),
                platform_id: candidate.platform_id,
                name: candidate.name,
                status: "existing".to_string(),
                message: "存在同名不同地址冲突，按策略跳过。".to_string(),
            });
            continue;
        }

        let (base_url, default_model, model_mapping, api_key) =
            extract_provider_fields_from_config(&row.settings_config);
        let new_id = if candidate.status == "conflict" {
            format!("cc-{}-{}", row.id, uuid::Uuid::new_v4().simple())
        } else {
            format!("cc-{}", row.id)
        };
        let display_name = if candidate.status == "conflict" {
            format!("{} (CC Switch)", row.name)
        } else {
            row.name.clone()
        };

        let mut secret_vault_key = None;
        let mut has_api_key_stored = false;
        let mut api_key_masked = None;
        if authorize_api_keys {
            if let Some(raw_key) = api_key {
                let vkey = format!("cc_switch::{new_id}");
                match privacy_vault::store_secret_at(&vault_path_at(vault_dir), &vkey, &raw_key) {
                    Ok(()) => {
                        secret_vault_key = Some(vkey);
                        has_api_key_stored = true;
                        api_key_masked = Some(mask_secret(&raw_key));
                    }
                    Err(e) => {
                        report.failed += 1;
                        report.items.push(MigrationItemResult {
                            id: row.id,
                            kind: "provider".to_string(),
                            platform_id: candidate.platform_id,
                            name: display_name,
                            status: "failed".to_string(),
                            message: format!("DPAPI 加密保存 API Key 失败，已中止该条目导入: {e}"),
                        });
                        continue;
                    }
                }
            }
        }

        let rec = CustomProviderRecord {
            id: new_id,
            platform_id: candidate.platform_id.clone(),
            name: display_name.clone(),
            base_url,
            default_model,
            model_mapping,
            notes: row.notes,
            website_url: row.website_url,
            source: "cc_switch".to_string(),
            source_id: Some(row.id.clone()),
            api_key_masked,
            has_api_key_stored,
            secret_vault_key,
            active: false, // NEVER auto-activate imported providers
            updated_at: now,
        };
        manifest.providers.insert(0, rec);
        manifest_changed = true;
        report.succeeded += 1;
        report.imported_providers += 1;
        report.items.push(MigrationItemResult {
            id: row.id,
            kind: "provider".to_string(),
            platform_id: candidate.platform_id,
            name: display_name,
            status: "succeeded".to_string(),
            message: if has_api_key_stored {
                "已导入（API Key 已通过 DPAPI 加密存储，未自动启用）。".to_string()
            } else {
                "已导入配置（未保存 API Key，未自动启用）。".to_string()
            },
        });
    }

    if manifest_changed {
        write_manifest_at(vault_dir, &manifest)?;
    }

    if let Some(d) = acct_dir.filter(|d| d.exists()) {
        for acct in read_cc_switch_account_identities(&d, existing_accounts) {
            if !selected_acct_set.contains(acct.id.as_str()) {
                continue;
            }
            if acct.status == "duplicate" {
                report.existing += 1;
                report.items.push(MigrationItemResult {
                    id: acct.id,
                    kind: "account".to_string(),
                    platform_id: acct.platform_id,
                    name: acct.label,
                    status: "existing".to_string(),
                    message: "已存在同平台账号，跳过重复导入。".to_string(),
                });
            } else {
                report.needs_auth += 1;
                report.items.push(MigrationItemResult {
                    id: acct.id,
                    kind: "account".to_string(),
                    platform_id: acct.platform_id,
                    name: acct.label,
                    status: "needs_auth".to_string(),
                    message: acct.reason,
                });
            }
        }
    }

    report.providers = manifest.providers;
    Ok(report)
}

// ==================== agy-tools Preview ====================

pub fn preview_agy_tools_at(
    agy_dir: &Path,
    existing_accounts: &[ExistingAccountRef],
) -> Result<AgyToolsPreviewResult, String> {
    let index_path = agy_dir.join("accounts.json");
    if !agy_dir.exists() || !index_path.exists() {
        return Ok(AgyToolsPreviewResult {
            source_label: agy_dir.to_string_lossy().to_string(),
            detected: false,
            accounts: Vec::new(),
            warnings: vec!["未找到 ~/.antigravity_tools/accounts.json 索引文件。".to_string()],
        });
    }

    let raw = fs::read_to_string(&index_path)
        .map_err(|e| format!("读取 agy-tools 索引失败: {e}"))?;
    let val: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("解析 agy-tools 索引失败: {e}"))?;

    let mut accounts = Vec::new();
    let arr = val
        .get("accounts")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    for item in arr {
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let email = item
            .get("email")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if email.is_empty() {
            continue;
        }
        let dup = existing_accounts.iter().any(|a| {
            a.platform_id == "antigravity"
                && (a.id == id
                    || a.email
                        .as_deref()
                        .map(|e| e.trim().eq_ignore_ascii_case(&email))
                        .unwrap_or(false))
        });

        let acct_file = agy_dir.join("accounts").join(format!("{id}.json"));
        let needs_oauth = if acct_file.exists() {
            fs::read_to_string(&acct_file)
                .ok()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .map(|v| {
                    let has_refresh = v
                        .get("token")
                        .and_then(|t| t.get("refresh_token"))
                        .and_then(Value::as_str)
                        .map(|s| !s.trim().is_empty())
                        .unwrap_or(false);
                    !has_refresh
                })
                .unwrap_or(true)
        } else {
            true
        };

        let (status, reason) = if dup {
            ("duplicate", "账号库中已存在该账号，将幂等跳过。")
        } else if needs_oauth {
            ("needs_auth", "缺少有效授权信息，导入后需完成官方 OAuth 重新授权。")
        } else {
            ("new", "可迁移到松松账号库（不自动覆盖现有当前账号）。")
        };

        accounts.push(MigrationAccountCandidate {
            id,
            platform_id: "antigravity".to_string(),
            label: email.clone(),
            email: Some(email),
            org_id: None,
            plan_label: item.get("tier").and_then(Value::as_str).map(str::to_string),
            source: "agy_tools".to_string(),
            status: status.to_string(),
            reason: reason.to_string(),
        });
    }

    Ok(AgyToolsPreviewResult {
        source_label: agy_dir.to_string_lossy().to_string(),
        detected: true,
        accounts,
        warnings: Vec::new(),
    })
}

pub fn default_cc_switch_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".cc-switch")
}

pub fn default_agy_tools_dir() -> PathBuf {
    dirs::home_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join(".antigravity_tools")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discover_local_tools_checks_existence_only() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let roaming = dir.path().join("roaming");
        fs::create_dir_all(home.join(".cc-switch")).unwrap();
        fs::create_dir_all(home.join(".codex")).unwrap();
        fs::create_dir_all(roaming.join("Cursor")).unwrap();
        fs::create_dir_all(roaming.join("Code").join("User").join("globalStorage")).unwrap();

        let found = discover_local_tools_at(&home, Some(&roaming), None);
        let cc = found.iter().find(|x| x.id == "cc_switch").unwrap();
        assert_eq!(cc.category, "migration_tool");
        assert_eq!(cc.import_action, "cc_switch");
        assert!(cc.detected);
        assert!(cc.supports_providers);
        assert!(cc.supports_accounts);

        let codex_cli = found.iter().find(|x| x.id == "codex_cli").unwrap();
        assert_eq!(codex_cli.category, "cli");
        assert_eq!(codex_cli.platform_id.as_deref(), Some("codex"));
        assert!(codex_cli.detected);

        let agy = found.iter().find(|x| x.id == "agy_tools").unwrap();
        assert_eq!(agy.category, "migration_tool");
        assert!(!agy.detected);

        let cursor = found.iter().find(|x| x.id == "cursor").unwrap();
        assert_eq!(cursor.category, "desktop_app");
        assert_eq!(cursor.platform_id.as_deref(), Some("cursor"));
        assert!(cursor.detected);

        let ag_ext = found.iter().find(|x| x.id == "antigravity_ext").unwrap();
        assert_eq!(ag_ext.category, "ide_extension");
        assert_eq!(ag_ext.import_action, "extension_sync");
        assert!(ag_ext.detected);
    }

    #[test]
    fn cc_switch_sql_parser_extracts_providers_and_ignores_destructive_sql() {
        let sql = r#"
            -- CC Switch backup test
            DROP TABLE IF EXISTS secrets;
            ATTACH DATABASE '/tmp/evil.db' AS evil;
            INSERT INTO providers (id, app_type, name, settings_config, website_url, notes) VALUES (
                'p1',
                'claude',
                'Relay Claude',
                '{"env":{"ANTHROPIC_BASE_URL":"https://relay.example.com/v1","ANTHROPIC_AUTH_TOKEN":"sk-ant-synth-1234567890","ANTHROPIC_MODEL":"claude-sonnet-4-5","ANTHROPIC_DEFAULT_HAIKU_MODEL":"claude-haiku-4-5"}}',
                'https://relay.example.com',
                'Work relay'
            );
            DELETE FROM providers;
        "#;
        let (rows, ignored) = parse_cc_switch_sql_export(sql);
        assert_eq!(rows.len(), 1);
        assert!(ignored >= 3);
        assert_eq!(rows[0].id, "p1");
        assert_eq!(rows[0].app_type, "claude");
        let (url, model, mapping, key) = extract_provider_fields_from_config(&rows[0].settings_config);
        assert_eq!(url, "https://relay.example.com/v1");
        assert_eq!(model, "claude-sonnet-4-5");
        assert_eq!(mapping.get("haiku").map(String::as_str), Some("claude-haiku-4-5"));
        assert_eq!(key.as_deref(), Some("sk-ant-synth-1234567890"));
    }

    #[test]
    fn cc_switch_sqlite_preview_classifies_new_duplicate_conflict_and_masks_keys() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("cc-switch.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute(
            "CREATE TABLE providers (id TEXT PRIMARY KEY, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT, notes TEXT, sort_index INTEGER)",
            [],
        ).unwrap();
        let secret = "sk-synth-super-secret-9999";
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "new-1", "claude", "NewRelay",
                format!(r#"{{"env":{{"ANTHROPIC_BASE_URL":"https://new.example.com","ANTHROPIC_AUTH_TOKEN":"{secret}","ANTHROPIC_MODEL":"sonnet"}}}}"#),
                "https://new.example.com", "note", 1
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "dup-1", "codex", "SameRelay",
                r#"{"OPENAI_BASE_URL":"https://same.example.com/v1"}"#,
                "", "", 2
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "conf-1", "codex", "ConflictRelay",
                r#"{"OPENAI_BASE_URL":"https://other.example.com/v1"}"#,
                "", "", 3
            ],
        ).unwrap();
        drop(conn);

        let existing = vec![
            ExistingProviderRef {
                id: "x1".into(),
                platform_id: "codex".into(),
                name: "SameRelay".into(),
                base_url: "https://same.example.com/v1".into(),
            },
            ExistingProviderRef {
                id: "x2".into(),
                platform_id: "codex".into(),
                name: "ConflictRelay".into(),
                base_url: "https://orig.example.com/v1".into(),
            },
        ];

        let preview = preview_cc_switch_at(Some(&db), dir.path(), &dir.path().join("vault"), &existing, &[]).unwrap();
        let json = serde_json::to_string(&preview).unwrap();
        assert!(!json.contains(secret), "Preview must never expose plaintext key!");
        assert_eq!(preview.providers.len(), 3);
        assert_eq!(preview.providers[0].status, "new");
        assert!(preview.providers[0].has_api_key);
        assert_eq!(preview.providers[1].status, "duplicate");
        assert_eq!(preview.providers[2].status, "conflict");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn cc_switch_import_is_idempotent_respects_key_auth_and_uses_dpapi_vault() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("cc-switch.db");
        let vault = dir.path().join("vault");
        let secret = "sk-synth-dpapi-test-8888";
        let conn = Connection::open(&db).unwrap();
        conn.execute(
            "CREATE TABLE providers (id TEXT PRIMARY KEY, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT, notes TEXT, sort_index INTEGER)",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "p-no-key", "claude", "NoKeyAuth",
                format!(r#"{{"env":{{"ANTHROPIC_BASE_URL":"https://a.example.com","ANTHROPIC_AUTH_TOKEN":"{secret}"}}}}"#),
                "", "", 1
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "p-with-key", "codex", "WithKeyAuth",
                format!(r#"{{"OPENAI_BASE_URL":"https://b.example.com","OPENAI_API_KEY":"{secret}"}}"#),
                "", "", 2
            ],
        ).unwrap();
        drop(conn);

        // Import without key authorization
        let r1 = import_cc_switch_at(
            Some(&db), dir.path(), &vault,
            &["p-no-key".into()], &[], false, "skip", &[], &[],
        ).unwrap();
        assert_eq!(r1.succeeded, 1);
        assert_eq!(r1.providers[0].has_api_key_stored, false);
        assert_eq!(r1.providers[0].active, false);

        // Re-import same ID -> idempotent skip!
        let r2 = import_cc_switch_at(
            Some(&db), dir.path(), &vault,
            &["p-no-key".into()], &[], false, "skip", &[], &[],
        ).unwrap();
        assert_eq!(r2.succeeded, 0);
        assert_eq!(r2.existing, 1);

        // Import with key authorization -> stored in DPAPI vault, ZERO plaintext in manifest
        let r3 = import_cc_switch_at(
            Some(&db), dir.path(), &vault,
            &["p-with-key".into()], &[], true, "skip", &[], &[],
        ).unwrap();
        let manifest_raw = fs::read_to_string(manifest_path_at(&vault)).unwrap();
        assert!(!manifest_raw.contains(secret), "Manifest must never contain plaintext key!");
        let vault_raw = fs::read_to_string(vault_path_at(&vault)).unwrap();
        assert!(!vault_raw.contains(secret), "Vault file must never contain plaintext key!");
        assert_eq!(r3.succeeded, 1);
        let imported = r3.providers.iter().find(|p| p.source_id.as_deref() == Some("p-with-key")).unwrap();
        assert!(imported.has_api_key_stored);
        assert!(!imported.active);
        let recovered = privacy_vault::read_secret_at(&vault_path_at(&vault), imported.secret_vault_key.as_deref().unwrap()).unwrap();
        assert_eq!(recovered.as_deref(), Some(secret));
    }

    #[test]
    fn agy_tools_preview_detects_new_duplicate_and_needs_auth() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("accounts")).unwrap();
        fs::write(
            dir.path().join("accounts.json"),
            r#"{"accounts":[{"id":"a1","email":"new@example.com"},{"id":"a2","email":"dup@example.com"},{"id":"a3","email":"noauth@example.com"}]}"#,
        ).unwrap();
        fs::write(
            dir.path().join("accounts/a1.json"),
            r#"{"email":"new@example.com","token":{"refresh_token":"rt-synth-1"}}"#,
        ).unwrap();
        fs::write(
            dir.path().join("accounts/a3.json"),
            r#"{"email":"noauth@example.com","token":{}}"#,
        ).unwrap();

        let existing = vec![ExistingAccountRef {
            id: "other".into(),
            platform_id: "antigravity".into(),
            email: Some("dup@example.com".into()),
            org_id: None,
        }];
        let preview = preview_agy_tools_at(dir.path(), &existing).unwrap();
        assert!(preview.detected);
        assert_eq!(preview.accounts.len(), 3);
        assert_eq!(preview.accounts[0].status, "new");
        assert_eq!(preview.accounts[1].status, "duplicate");
        assert_eq!(preview.accounts[2].status, "needs_auth");
        let serialized = serde_json::to_string(&preview).unwrap();
        assert!(!serialized.contains("rt-synth-1"), "Preview must never expose refresh tokens!");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn failed_vault_write_leaves_source_untouched_and_manifest_clean() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("cc-switch.db");
        let vault_dir = dir.path().join("vault");
        fs::create_dir_all(&vault_dir).unwrap();
        // Force vault file write failure by placing a directory at the vault path.
        fs::create_dir_all(vault_path_at(&vault_dir)).unwrap();

        let conn = Connection::open(&db).unwrap();
        conn.execute(
            "CREATE TABLE providers (id TEXT, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT, notes TEXT, sort_index INTEGER)",
            [],
        ).unwrap();
        let secret = "sk-ROLLBACK_SYNTH_123456";
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "p-fail", "codex", "RollbackDemo",
                format!(r#"{{"OPENAI_BASE_URL":"https://c.example.com","OPENAI_API_KEY":"{secret}"}}"#),
                "", "", 1
            ],
        ).unwrap();
        drop(conn);
        let db_before = fs::read(&db).unwrap();

        let report = import_cc_switch_at(
            Some(&db),
            dir.path(),
            &vault_dir,
            &["p-fail".into()],
            &[],
            true,
            "skip",
            &[],
            &[],
        ).unwrap();
        assert_eq!(report.succeeded, 0);
        assert_eq!(report.failed, 1);
        assert_eq!(fs::read(&db).unwrap(), db_before, "Source DB must never be modified!");
        assert!(read_manifest_at(&vault_dir).unwrap().providers.is_empty(), "Partial entry must not enter manifest!");
    }
}
