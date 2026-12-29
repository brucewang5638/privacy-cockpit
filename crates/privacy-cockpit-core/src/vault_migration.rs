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

use crate::privacy_vault;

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
    pub label: Option<String>,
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
pub struct ExtractedAccountCandidate {
    pub id: String,
    pub source_id: String,
    pub source_name: String,
    /// "desktop_app" | "cli" | "ide_extension" | "migration_tool"
    pub category: String,
    /// "account" | "provider"
    pub kind: String,
    pub platform_id: String,
    pub label: String,
    pub detail: String,
    /// "new" | "duplicate" | "conflict" | "needs_auth"
    pub status: String,
    pub reason: String,
    /// "local_import" | "extension_sync" | "codebuddy_vscode_ext" | "codebuddy_cn_vscode_ext"
    /// | "codebuddy_cli" | "cc_switch_provider" | "cc_switch_account" | "agy_tools" | "oauth_only"
    pub import_action: String,
    #[serde(default)]
    pub cc_item_id: Option<String>,
    #[serde(default)]
    pub has_api_key: bool,
    #[serde(default)]
    pub source_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnifiedScanResult {
    #[serde(default)]
    pub platform_filter: Option<String>,
    pub items: Vec<ExtractedAccountCandidate>,
    pub detected_sources: Vec<DiscoveredToolSource>,
    pub warnings: Vec<String>,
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
    category: Option<String>,
    meta: Option<String>,
}

/// In-memory-only OAuth account extracted from CC Switch (`codex_oauth_auth.json`,
/// `agy_accounts.json`, or inline `providers.settings_config.auth.tokens`).
/// Deliberately NOT `Serialize` so raw tokens can never leak into preview/IPC responses.
#[derive(Debug, Clone)]
pub struct ExtractedCcSwitchOAuthAccount {
    pub id: String,
    pub platform_id: String, // "codex" | "antigravity"
    pub email: String,
    pub name: Option<String>,
    pub id_token: Option<String>,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub expires_in: Option<i64>,
    pub project_id: Option<String>,
    pub org_id: Option<String>,
    pub plan_label: Option<String>,
    pub requires_reauth: bool,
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

fn map_cc_switch_app_type(app_type: &str) -> Option<String> {
    match app_type.trim().to_ascii_lowercase().as_str() {
        "claude" | "claude-code" | "claude_code" | "claude_manager" | "claude-desktop" => {
            Some("claude_manager".to_string())
        }
        "codex" | "openai" => Some("codex".to_string()),
        "agy" | "antigravity" => Some("antigravity".to_string()),
        "gemini" | "gemini-cli" | "gemini_desktop" => Some("gemini_desktop".to_string()),
        "grokbuild" | "grok" => Some("grok".to_string()),
        _ => None,
    }
}

fn has_auth_binding(meta: Option<&str>) -> bool {
    let Some(raw) = meta.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return false;
    };
    matches!(val.get("authBinding"), Some(v) if !v.is_null())
}

fn extract_inline_codex_oauth_from_config(
    row: &ParsedProviderRow,
) -> Option<ExtractedCcSwitchOAuthAccount> {
    let pid = map_cc_switch_app_type(&row.app_type)?;
    if pid != "codex" {
        return None;
    }
    let val = serde_json::from_str::<Value>(&row.settings_config).ok()?;
    let tokens_obj = val
        .get("auth")
        .and_then(|a| a.get("tokens"))
        .or_else(|| val.get("tokens"))
        .and_then(Value::as_object)?;

    let non_empty_str = |k: &str| {
        tokens_obj
            .get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };

    let id_token = non_empty_str("id_token");
    let access_token = non_empty_str("access_token");
    let refresh_token = non_empty_str("refresh_token");
    if id_token.is_none() && refresh_token.is_none() {
        return None;
    }

    let email = non_empty_str("email")
        .or_else(|| id_token.as_deref().and_then(decode_jwt_email))?;

    Some(ExtractedCcSwitchOAuthAccount {
        id: format!("inline-codex::{}", row.id),
        platform_id: "codex".to_string(),
        email,
        name: None,
        id_token,
        access_token,
        refresh_token,
        expires_in: None,
        project_id: None,
        org_id: non_empty_str("organization_id"),
        plan_label: non_empty_str("plan_type"),
        requires_reauth: false,
    })
}

fn is_empty_official_placeholder(
    row: &ParsedProviderRow,
    fields: &ExtractedProviderConfigFields,
) -> bool {
    if !fields.base_url.is_empty() || fields.api_key.is_some() {
        return false;
    }
    if extract_inline_codex_oauth_from_config(row).is_some() {
        return false;
    }
    row.category
        .as_deref()
        .map(|c| c.trim().eq_ignore_ascii_case("official"))
        .unwrap_or(false)
        || row.id.to_ascii_lowercase().ends_with("-official")
        || has_auth_binding(row.meta.as_deref())
}

fn normalize_url(raw: &str) -> String {
    raw.trim().trim_end_matches('/').to_ascii_lowercase()
}

/// In-memory-only payload extracted from CC Switch for importing into real
/// platform accounts (`claude_account` / `codex_account`). Deliberately NOT
/// `Serialize` so raw API keys can never be serialized into preview/IPC responses.
#[derive(Debug, Clone)]
pub struct ExtractedCcSwitchProviderPayload {
    pub id: String,
    pub app_type: String,
    pub platform_id: String,
    pub name: String,
    pub base_url: String,
    pub default_model: String,
    pub model_mapping: BTreeMap<String, String>,
    pub extra_env: BTreeMap<String, String>,
    pub api_key_field: Option<String>,
    pub wire_api: Option<String>,
    pub notes: String,
    pub website_url: Option<String>,
    pub api_key: Option<String>,
}

#[derive(Debug, Clone, Default)]
struct ExtractedProviderConfigFields {
    base_url: String,
    default_model: String,
    model_mapping: BTreeMap<String, String>,
    extra_env: BTreeMap<String, String>,
    api_key_field: Option<String>,
    wire_api: Option<String>,
    api_key: Option<String>,
}

fn is_secret_env_key(key: &str) -> bool {
    matches!(
        key.trim().to_ascii_uppercase().as_str(),
        "ANTHROPIC_AUTH_TOKEN"
            | "ANTHROPIC_API_KEY"
            | "OPENAI_API_KEY"
            | "GEMINI_API_KEY"
            | "API_KEY"
            | "APIKEY"
            | "TOKEN"
            | "ANTHROPIC_BASE_URL"
            | "OPENAI_BASE_URL"
            | "GEMINI_API_BASE"
    )
}

fn normalize_wire_api_value(raw: &str) -> Option<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "responses" => Some("responses".to_string()),
        "chat" | "chat_completions" | "chat-completions" => Some("chat_completions".to_string()),
        "anthropic" => Some("anthropic".to_string()),
        _ => None,
    }
}

fn extract_provider_fields_detailed(settings_config: &str) -> ExtractedProviderConfigFields {
    let Ok(val) = serde_json::from_str::<Value>(settings_config) else {
        return ExtractedProviderConfigFields::default();
    };

    let mut out = ExtractedProviderConfigFields::default();

    let read_from_obj = |obj: &serde_json::Map<String, Value>,
                         out: &mut ExtractedProviderConfigFields,
                         collect_extra_env: bool| {
        for k in [
            "ANTHROPIC_BASE_URL",
            "OPENAI_BASE_URL",
            "GEMINI_API_BASE",
            "base_url",
            "baseURL",
            "baseUrl",
            "api_base",
        ] {
            if out.base_url.is_empty() {
                if let Some(s) = obj.get(k).and_then(Value::as_str) {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        out.base_url = trimmed.to_string();
                    }
                }
            }
        }
        for k in ["ANTHROPIC_MODEL", "OPENAI_MODEL", "model", "defaultModel"] {
            if out.default_model.is_empty() {
                if let Some(s) = obj.get(k).and_then(Value::as_str) {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        out.default_model = trimmed.to_string();
                    }
                }
            }
        }
        if out.wire_api.is_none() {
            for k in ["wire_api", "wireApi"] {
                if let Some(s) = obj.get(k).and_then(Value::as_str) {
                    if let Some(norm) = normalize_wire_api_value(s) {
                        out.wire_api = Some(norm);
                        break;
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
                    out.model_mapping.insert(alias.to_string(), trimmed.to_string());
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
            if out.api_key.is_none() {
                if let Some(s) = obj.get(k).and_then(Value::as_str) {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        out.api_key = Some(trimmed.to_string());
                        if matches!(k, "ANTHROPIC_API_KEY" | "ANTHROPIC_AUTH_TOKEN") {
                            out.api_key_field = Some(k.to_string());
                        }
                    }
                }
            }
        }
        if collect_extra_env {
            for (k, v) in obj {
                let upper = k.trim().to_ascii_uppercase();
                if !(upper.starts_with("ANTHROPIC_") || upper.starts_with("CLAUDE_")) {
                    continue;
                }
                if is_secret_env_key(&upper) {
                    continue;
                }
                if let Some(s) = v.as_str() {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        out.extra_env.insert(k.trim().to_string(), trimmed.to_string());
                    }
                }
            }
        }
    };

    if let Some(obj) = val.as_object() {
        if let Some(env_obj) = obj.get("env").and_then(Value::as_object) {
            read_from_obj(env_obj, &mut out, true);
        }
        if let Some(auth_obj) = obj.get("auth").and_then(Value::as_object) {
            read_from_obj(auth_obj, &mut out, false);
        }
        read_from_obj(obj, &mut out, false);
        // Codex TOML-in-config string fallback
        if let Some(config_toml) = obj.get("config").and_then(Value::as_str) {
            for line in config_toml.lines() {
                let trimmed = line.trim();
                if out.base_url.is_empty() && trimmed.starts_with("base_url") {
                    if let Some(v) = trimmed.split_once('=').map(|x| x.1.trim().trim_matches('"')) {
                        if !v.is_empty() {
                            out.base_url = v.to_string();
                        }
                    }
                }
                if out.default_model.is_empty()
                    && trimmed.starts_with("model")
                    && !trimmed.starts_with("model_")
                {
                    if let Some(v) = trimmed.split_once('=').map(|x| x.1.trim().trim_matches('"')) {
                        if !v.is_empty() {
                            out.default_model = v.to_string();
                        }
                    }
                }
                if out.wire_api.is_none() && trimmed.starts_with("wire_api") {
                    if let Some(v) = trimmed.split_once('=').map(|x| x.1.trim().trim_matches('"')) {
                        out.wire_api = normalize_wire_api_value(v);
                    }
                }
            }
        }
    }

    out
}

fn extract_provider_fields_from_config(
    settings_config: &str,
) -> (String, String, BTreeMap<String, String>, Option<String>) {
    let f = extract_provider_fields_detailed(settings_config);
    (f.base_url, f.default_model, f.model_mapping, f.api_key)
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

pub fn read_custom_provider_secret_at(
    vault_dir: &Path,
    id: &str,
) -> Result<Option<(CustomProviderRecord, Option<String>)>, String> {
    let manifest = read_manifest_at(vault_dir)?;
    let Some(rec) = manifest.providers.into_iter().find(|p| p.id == id) else {
        return Ok(None);
    };
    let secret = if let Some(vkey) = rec.secret_vault_key.as_deref() {
        privacy_vault::read_secret_at(&vault_path_at(vault_dir), vkey)?
    } else {
        None
    };
    Ok(Some((rec, secret)))
}

pub fn load_cc_switch_provider_payloads(
    file_path: Option<&Path>,
    default_cc_dir: &Path,
) -> Result<(Vec<ExtractedCcSwitchProviderPayload>, Option<PathBuf>), String> {
    let (_source_label, _source_kind, rows, _warnings, acct_dir) =
        load_cc_switch_rows(file_path, default_cc_dir)?;
    let payloads = rows
        .into_iter()
        .filter_map(|row| {
            let platform_id = map_cc_switch_app_type(&row.app_type)?;
            let fields = extract_provider_fields_detailed(&row.settings_config);
            if extract_inline_codex_oauth_from_config(&row).is_some()
                || is_empty_official_placeholder(&row, &fields)
            {
                return None;
            }
            Some(ExtractedCcSwitchProviderPayload {
                id: row.id,
                app_type: row.app_type,
                platform_id,
                name: row.name,
                base_url: fields.base_url,
                default_model: fields.default_model,
                model_mapping: fields.model_mapping,
                extra_env: fields.extra_env,
                api_key_field: fields.api_key_field,
                wire_api: fields.wire_api,
                notes: row.notes,
                website_url: row.website_url,
                api_key: fields.api_key,
            })
        })
        .collect();
    Ok((payloads, acct_dir))
}

pub fn load_cc_switch_oauth_accounts(
    file_path: Option<&Path>,
    default_cc_dir: &Path,
) -> Result<Vec<ExtractedCcSwitchOAuthAccount>, String> {
    let (_source_label, _source_kind, rows, _warnings, acct_dir) =
        load_cc_switch_rows(file_path, default_cc_dir)?;
    Ok(load_cc_switch_oauth_accounts_at(acct_dir.as_deref(), &rows))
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

pub fn matches_platform_filter(filter: Option<&str>, platform_id: &str) -> bool {
    let Some(raw) = filter.map(str::trim).filter(|s| !s.is_empty() && *s != "all") else {
        return true;
    };
    let f = raw.to_ascii_lowercase();
    let p = platform_id.trim().to_ascii_lowercase();
    if f == p {
        return true;
    }
    if f == "antigravity" && p == "antigravity_ide" {
        return true;
    }
    if f == "antigravity_ide" && p == "antigravity" {
        return true;
    }
    false
}

fn category_rank(category: &str) -> u8 {
    match category {
        "desktop_app" => 0,
        "cli" => 1,
        "ide_extension" => 2,
        "migration_tool" => 3,
        _ => 9,
    }
}

fn ide_extension_dirs(home: &Path) -> Vec<PathBuf> {
    vec![
        home.join(".vscode").join("extensions"),
        home.join(".vscode-insiders").join("extensions"),
        home.join(".cursor").join("extensions"),
        home.join(".windsurf").join("extensions"),
        home.join(".trae").join("extensions"),
        home.join(".codebuddy").join("extensions"),
        home.join(".qoder").join("extensions"),
    ]
}

fn ide_host_roots(roaming: Option<&Path>) -> Vec<PathBuf> {
    let Some(r) = roaming else {
        return Vec::new();
    };
    vec![
        r.join("Code"),
        r.join("Code - Insiders"),
        r.join("Antigravity IDE"),
        r.join("CodeBuddy"),
        r.join("CodeBuddy CN"),
        r.join("Qoder"),
        r.join("QoderCN"),
        r.join("Cursor"),
        r.join("Windsurf"),
        r.join("Trae"),
    ]
}

fn find_ide_extension_paths(
    home: &Path,
    roaming: Option<&Path>,
    ext_prefixes: &[&str],
    global_storage_ids: &[&str],
    extra_paths: &[PathBuf],
) -> Vec<String> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    let mut push_unique = |p: PathBuf| {
        let s = p.to_string_lossy().to_string();
        if seen.insert(s.clone()) {
            found.push(s);
        }
    };

    for ext_root in ide_extension_dirs(home) {
        if !ext_root.is_dir() {
            continue;
        }
        let Ok(entries) = fs::read_dir(&ext_root) else {
            continue;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
            if ext_prefixes
                .iter()
                .any(|prefix| name.starts_with(&prefix.to_ascii_lowercase()))
            {
                push_unique(entry.path());
            }
        }
    }

    for host in ide_host_roots(roaming) {
        let gs = host.join("User").join("globalStorage");
        if !gs.is_dir() {
            continue;
        }
        for storage_id in global_storage_ids {
            let candidate = gs.join(storage_id);
            if candidate.exists() {
                push_unique(candidate);
            }
        }
    }

    for extra in extra_paths {
        if !extra.as_os_str().is_empty() && extra.exists() {
            push_unique(extra.clone());
        }
    }

    found
}

pub fn codebuddy_cli_auth_file(home: &Path, local_app: Option<&Path>) -> PathBuf {
    #[cfg(target_os = "macos")]
    let root = {
        let _ = local_app;
        home.join("Library").join("Application Support")
    };
    #[cfg(target_os = "windows")]
    let root = local_app
        .map(Path::to_path_buf)
        .unwrap_or_else(|| home.join("AppData").join("Local"));
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let root = local_app
        .map(Path::to_path_buf)
        .unwrap_or_else(|| home.join(".local").join("share"));
    root.join("CodeBuddyExtension")
        .join("Data")
        .join("Public")
        .join("auth")
        .join("Tencent-Cloud.coding-copilot.info")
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
            .filter(|p| !p.as_os_str().is_empty() && p.exists())
            .map(|p| p.to_string_lossy().to_string())
            .collect()
    };

    let mut out = Vec::new();

    // 1. Desktop Apps (本机 App)
    let mut app_and_cli_specs: Vec<(&str, &str, &str, &str, &str, Vec<PathBuf>)> = vec![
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
            "trae_cn",
            "Trae CN",
            "desktop_app",
            "trae_cn",
            "local_import",
            vec![roaming.map(|p| p.join("Trae CN")).unwrap_or_default()],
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
            "codebuddy_cn",
            "CodeBuddy CN",
            "desktop_app",
            "codebuddy_cn",
            "local_import",
            vec![roaming.map(|p| p.join("CodeBuddy CN")).unwrap_or_default()],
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
            "qoder_cn",
            "Qoder CN",
            "desktop_app",
            "qoder_cn",
            "local_import",
            vec![
                roaming.map(|p| p.join("QoderCN")).unwrap_or_default(),
                roaming.map(|p| p.join("Qoder CN")).unwrap_or_default(),
            ],
        ),
        (
            "minimaxcode",
            "MiniMax Code",
            "desktop_app",
            "minimaxcode",
            "local_import",
            vec![
                roaming.map(|p| p.join("MiniMax Code")).unwrap_or_default(),
                local_app.map(|p| p.join("MiniMax Code")).unwrap_or_default(),
            ],
        ),
        (
            "t3code",
            "T3Code",
            "desktop_app",
            "t3code",
            "local_import",
            vec![
                roaming.map(|p| p.join("T3Code")).unwrap_or_default(),
                home.join(".t3code"),
            ],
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
        // 2. CLI tools (CLI)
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
        (
            "codebuddy_cli",
            "CodeBuddy CLI (cbc)",
            "cli",
            "codebuddy",
            "codebuddy_cli",
            vec![codebuddy_cli_auth_file(home, local_app)],
        ),
        (
            "qoder_cli",
            "Qoder CLI (~/.qoder)",
            "cli",
            "qoder",
            "local_import",
            vec![home.join(".qoder")],
        ),
        (
            "qoder_cn_cli",
            "Qoder CN CLI (~/.qoder-cn)",
            "cli",
            "qoder_cn",
            "local_import",
            vec![home.join(".qoder-cn")],
        ),
    ];

    for (id, name, category, platform_id, import_action, raw_paths) in app_and_cli_specs.drain(..) {
        let found = existing_paths(raw_paths);
        let desc = match import_action {
            "oauth_only" => format!("{name} 需通过官方 OAuth 登录接入。"),
            "codebuddy_cli" => format!("读取 {name} 登录态并按域名自动识别国际版 / CN 版。"),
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

    // 3. IDE Extensions / Plugins (插件扩展) — scan real extension dirs & globalStorage
    let ag_ide_db = roaming
        .map(|p| p.join("Antigravity IDE").join("User").join("globalStorage").join("state.vscdb"))
        .unwrap_or_default();
    let qoder_cn_db = roaming
        .map(|p| p.join("QoderCN").join("User").join("globalStorage").join("state.vscdb"))
        .unwrap_or_default();

    let ext_specs: Vec<(&str, &str, &str, &str, &[&str], &[&str], Vec<PathBuf>)> = vec![
        (
            "codex_vscode_ext",
            "VS Code · Codex 扩展",
            "codex",
            "local_import",
            &["openai.chatgpt"],
            &["openai.chatgpt"],
            vec![],
        ),
        (
            "claude_vscode_ext",
            "VS Code · Claude Code 扩展",
            "claude_manager",
            "local_import",
            &["anthropic.claude-code"],
            &["anthropic.claude-code"],
            vec![],
        ),
        (
            "antigravity_ext",
            "Antigravity IDE / VS Code 扩展",
            "antigravity",
            "extension_sync",
            &["google.antigravity", "antigravity"],
            &["google.antigravity", "antigravity"],
            vec![ag_ide_db],
        ),
        (
            "copilot_ext",
            "GitHub Copilot VS Code 插件",
            "github-copilot",
            "local_import",
            &["github.copilot"],
            &["github.copilot", "github.copilot-chat"],
            vec![],
        ),
        (
            "codebuddy_vscode_ext",
            "CodeBuddy IDE / VS Code 插件",
            "codebuddy",
            "codebuddy_vscode_ext",
            &["tencent-cloud.coding-copilot"],
            &["tencent-cloud.coding-copilot"],
            vec![],
        ),
        (
            "codebuddy_cn_vscode_ext",
            "CodeBuddy CN VS Code 插件",
            "codebuddy_cn",
            "codebuddy_cn_vscode_ext",
            &["tencent-cloud.coding-copilot"],
            &["tencent-cloud.coding-copilot"],
            vec![],
        ),
        (
            "qoder_vscode_ext",
            "Qoder / 灵码 VS Code 插件",
            "qoder",
            "local_import",
            &["qoder.", "aliyun.qoder", "tongyi.lingma", "alibaba-cloud.tongyi-lingma"],
            &["qoder.", "aliyun.qoder", "tongyi.lingma", "alibaba-cloud.tongyi-lingma"],
            vec![],
        ),
        (
            "qoder_cn_vscode_ext",
            "Qoder CN / 灵码插件",
            "qoder_cn",
            "local_import",
            &["qoder-cn", "tongyi.lingma", "alibaba-cloud.tongyi-lingma"],
            &["qoder-cn", "tongyi.lingma"],
            vec![qoder_cn_db],
        ),
        (
            "windsurf_vscode_ext",
            "Windsurf / Codeium VS Code 插件",
            "windsurf",
            "local_import",
            &["codeium.codeium", "codeium.windsurf"],
            &["codeium.codeium", "codeium.windsurf"],
            vec![],
        ),
        (
            "kiro_vscode_ext",
            "Kiro / Amazon Q VS Code 插件",
            "kiro",
            "local_import",
            &["amazonwebservices.amazon-q-vscode", "kiro."],
            &["amazonwebservices.amazon-q-vscode", "kiro."],
            vec![],
        ),
    ];

    for (id, name, platform_id, import_action, prefixes, gs_ids, extra) in ext_specs {
        let found = find_ide_extension_paths(home, roaming, prefixes, gs_ids, &extra);
        let desc = match import_action {
            "extension_sync" => format!("从 {name} 授权同步已登录账号（勾选确认后才会读取）。"),
            "codebuddy_vscode_ext" | "codebuddy_cn_vscode_ext" => {
                format!("读取 {name} 的登录会话（勾选确认后导入，不会修改原扩展数据）。")
            }
            _ => format!("从 {name} 提取本机已登录账号。"),
        };
        out.push(DiscoveredToolSource {
            id: id.to_string(),
            name: name.to_string(),
            category: "ide_extension".to_string(),
            platform_id: Some(platform_id.to_string()),
            import_action: import_action.to_string(),
            detected: !found.is_empty(),
            detected_paths: found,
            supports_accounts: true,
            supports_providers: false,
            description: desc,
            auth_note: "扫描阶段仅检测扩展目录存在，不读取任何凭据内容。".to_string(),
        });
    }

    // 4. Third-party Migration Tools (第三方工具)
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
        description: "可预览并按项勾选迁移 ~/.antigravity_tools/ 中的账号。".to_string(),
        auth_note: "仅在预览中展示脱敏身份，不展示任何 Refresh Token。".to_string(),
    });

    out
}

pub fn discover_local_tools_filtered(platform_filter: Option<&str>) -> Vec<DiscoveredToolSource> {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let roaming = dirs::config_dir();
    let local_app = dirs::data_local_dir();
    discover_local_tools_at(&home, roaming.as_deref(), local_app.as_deref())
        .into_iter()
        .filter(|src| match &src.platform_id {
            Some(pid) => matches_platform_filter(platform_filter, pid),
            None => {
                // Multi-platform migration tools (e.g., CC Switch) remain visible for Codex / Claude / Gemini / Antigravity
                match platform_filter.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
                    None => true,
                    Some(f) => matches!(
                        f.to_ascii_lowercase().as_str(),
                        "codex" | "claude_manager" | "gemini_desktop" | "antigravity" | "antigravity_ide"
                    ),
                }
            }
        })
        .collect()
}

// ==================== Unified Read-Only Candidate Extraction ====================

fn is_duplicate_account(
    existing_accounts: &[ExistingAccountRef],
    platform_id: &str,
    identity: &str,
) -> bool {
    let target = identity.trim().to_ascii_lowercase();
    if target.is_empty() {
        return false;
    }
    existing_accounts.iter().any(|a| {
        a.platform_id.eq_ignore_ascii_case(platform_id)
            && a.email
                .as_deref()
                .map(|e| e.trim().to_ascii_lowercase() == target)
                .unwrap_or(false)
    })
}

fn decode_jwt_email(token: &str) -> Option<String> {
    use base64::Engine;
    let payload = token.split('.').nth(1)?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(payload)
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(payload))
        .ok()?;
    let val: Value = serde_json::from_slice(&bytes).ok()?;
    val.get("email")
        .or_else(|| val.get("https://api.openai.com/profile").and_then(|p| p.get("email")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn peek_codex_auth_identity_at(auth_path: &Path) -> Option<(String, String)> {
    let raw = fs::read_to_string(auth_path).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    let email = val
        .get("tokens")
        .and_then(|t| t.get("email"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            val.get("tokens")
                .and_then(|t| t.get("id_token"))
                .and_then(Value::as_str)
                .and_then(decode_jwt_email)
        });
    if let Some(em) = email {
        return Some((em, "Codex OAuth 会话".to_string()));
    }
    if let Some(key) = val.get("OPENAI_API_KEY").and_then(Value::as_str) {
        if !key.trim().is_empty() {
            return Some((
                format!("API Key（{}）", mask_secret(key)),
                "Codex auth.json API Key 模式".to_string(),
            ));
        }
    }
    None
}

fn peek_claude_identity_at(home: &Path) -> Option<(String, String)> {
    let cfg_path = home.join(".claude.json");
    if let Ok(raw) = fs::read_to_string(&cfg_path) {
        if let Ok(val) = serde_json::from_str::<Value>(&raw) {
            if let Some(email) = val
                .get("oauthAccount")
                .and_then(|o| o.get("emailAddress"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some((email.to_string(), "Claude Code OAuth 会话".to_string()));
            }
        }
    }
    let cred_path = home.join(".claude").join(".credentials.json");
    if cred_path.exists() {
        return Some((
            "Claude 本机凭据（待导入识别）".to_string(),
            "已检测到 ~/.claude/.credentials.json".to_string(),
        ));
    }
    None
}

fn peek_codebuddy_cli_identity_at(auth_file: &Path) -> Option<(String, String, String)> {
    let logged_out = PathBuf::from(format!("{}.logged-out", auth_file.to_string_lossy()));
    if logged_out.exists() || !auth_file.exists() {
        return None;
    }
    let raw = fs::read_to_string(auth_file).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    let domain = val
        .get("auth")
        .and_then(|a| a.get("domain"))
        .or_else(|| val.get("domain"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let platform_id = if domain.contains("codebuddy.cn") {
        "codebuddy_cn"
    } else {
        "codebuddy"
    };
    let account_obj = val.get("account").and_then(Value::as_object);
    let label = account_obj
        .and_then(|o| {
            o.get("email")
                .or_else(|| o.get("nickname"))
                .or_else(|| o.get("uid"))
                .and_then(Value::as_str)
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)?;
    let detail = if domain.is_empty() {
        "CodeBuddy CLI 登录态".to_string()
    } else {
        format!("域名：{domain}")
    };
    Some((platform_id.to_string(), label, detail))
}

pub fn parse_codebuddy_label_and_region(secret: &str) -> Option<(String, String, String)> {
    let val: Value = serde_json::from_str(secret).ok()?;
    let domain = val
        .get("domain")
        .or_else(|| val.get("auth").and_then(|a| a.get("domain")))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let platform_id = if domain.contains("codebuddy.cn") {
        "codebuddy_cn"
    } else {
        "codebuddy"
    };
    let acct = val.get("account").and_then(Value::as_object);
    let label = acct
        .and_then(|o| {
            o.get("email")
                .or_else(|| o.get("nickname"))
                .or_else(|| o.get("label"))
                .or_else(|| o.get("uid"))
                .and_then(Value::as_str)
        })
        .or_else(|| val.get("email").and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)?;
    let detail = if domain.is_empty() {
        "IDE / VS Code 扩展登录态".to_string()
    } else {
        format!("扩展会话 · {domain}")
    };
    Some((platform_id.to_string(), label, detail))
}

fn peek_copilot_vscode_login_readonly(db_path: &Path) -> Option<String> {
    if !db_path.is_file() {
        return None;
    }
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    let raw: String = conn
        .query_row(
            "SELECT value FROM ItemTable WHERE key = 'github.copilot-github'",
            [],
            |row| row.get(0),
        )
        .ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
        if let Some(s) = val
            .as_str()
            .or_else(|| val.get("login").and_then(Value::as_str))
            .or_else(|| val.get("username").and_then(Value::as_str))
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(s.to_string());
        }
    }
    Some(trimmed.to_string())
}

fn make_local_candidate(
    source: &DiscoveredToolSource,
    platform_id: &str,
    label: String,
    detail: String,
    existing_accounts: &[ExistingAccountRef],
    source_path: Option<String>,
) -> ExtractedAccountCandidate {
    let is_placeholder = label.contains("待导入识别") || label.contains("点击导入提取");
    let dup = !is_placeholder && is_duplicate_account(existing_accounts, platform_id, &label);
    let (status, reason) = if source.import_action == "oauth_only" {
        ("needs_auth", "需通过官方 OAuth 登录完成授权接入。")
    } else if dup {
        ("duplicate", "账号库中已存在同平台同身份账号，默认跳过。")
    } else {
        ("new", "已从本机读取到可导入条目，勾选后导入。")
    };
    ExtractedAccountCandidate {
        id: format!("{}::{}::{}", source.id, platform_id, label),
        source_id: source.id.clone(),
        source_name: source.name.clone(),
        category: source.category.clone(),
        kind: "account".to_string(),
        platform_id: platform_id.to_string(),
        label,
        detail,
        status: status.to_string(),
        reason: reason.to_string(),
        import_action: source.import_action.clone(),
        cc_item_id: None,
        has_api_key: false,
        source_path,
    }
}

/// Optional live identity probe implemented by the desktop host (`src-tauri`)
/// to query platform-specific secure stores without coupling the core crate to
/// desktop/Tauri modules.
pub trait LiveIdentityProbe {
    fn probe_codebuddy_vscode_ext(&self) -> Option<(String, String, String, String)> {
        None
    }
    fn probe_platform(&self, _platform_id: &str, _source_name: &str) -> Option<(String, String)> {
        None
    }
}

pub struct NoopIdentityProbe;
impl LiveIdentityProbe for NoopIdentityProbe {}

/// Pure, testable read-only unified candidate scanner.
/// NEVER returns plaintext API keys or tokens; NEVER modifies external files or DBs.
pub fn scan_extractable_accounts_at(
    home: &Path,
    roaming: Option<&Path>,
    local_app: Option<&Path>,
    cc_dir: &Path,
    agy_dir: &Path,
    vault_dir: &Path,
    platform_filter: Option<&str>,
    existing_accounts: &[ExistingAccountRef],
    existing_providers: &[ExistingProviderRef],
    probe: &dyn LiveIdentityProbe,
) -> UnifiedScanResult {
    let normalized_filter = platform_filter
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all")
        .map(str::to_string);

    let all_sources = discover_local_tools_at(home, roaming, local_app);
    let detected_sources: Vec<DiscoveredToolSource> = all_sources
        .into_iter()
        .filter(|s| s.detected)
        .filter(|s| match &s.platform_id {
            Some(pid) => matches_platform_filter(normalized_filter.as_deref(), pid),
            None => match normalized_filter.as_deref() {
                None => true,
                Some(f) => matches!(
                    f.to_ascii_lowercase().as_str(),
                    "codex" | "claude_manager" | "gemini_desktop" | "antigravity" | "antigravity_ide"
                ),
            },
        })
        .collect();

    let mut items: Vec<ExtractedAccountCandidate> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();

    for source in &detected_sources {
        let first_path = source.detected_paths.first().cloned();
        match source.id.as_str() {
            "cc_switch" => {
                if let Ok(preview) = preview_cc_switch_at(
                    None,
                    cc_dir,
                    vault_dir,
                    existing_providers,
                    existing_accounts,
                ) {
                    warnings.extend(preview.warnings);
                    for p in preview.providers {
                        if !matches_platform_filter(normalized_filter.as_deref(), &p.platform_id) {
                            continue;
                        }
                        let mut detail_parts = Vec::new();
                        if !p.base_url.is_empty() {
                            detail_parts.push(p.base_url.clone());
                        }
                        if !p.default_model.is_empty() {
                            detail_parts.push(format!("模型 {}", p.default_model));
                        }
                        if let Some(masked) = p.api_key_masked.as_deref().filter(|s| !s.is_empty()) {
                            detail_parts.push(format!("Key {masked}"));
                        }
                        let is_direct_account = p.has_api_key
                            && matches!(p.platform_id.as_str(), "codex" | "claude_manager");
                        items.push(ExtractedAccountCandidate {
                            id: format!("cc_switch::provider::{}", p.id),
                            source_id: source.id.clone(),
                            source_name: source.name.clone(),
                            category: "migration_tool".to_string(),
                            kind: if is_direct_account {
                                "account".to_string()
                            } else {
                                "provider".to_string()
                            },
                            platform_id: p.platform_id,
                            label: p.name,
                            detail: detail_parts.join(" · "),
                            status: p.status,
                            reason: p.reason,
                            import_action: "cc_switch_provider".to_string(),
                            cc_item_id: Some(p.id),
                            has_api_key: p.has_api_key,
                            source_path: Some(preview.source_label.clone()),
                        });
                    }
                    for a in preview.accounts {
                        if !matches_platform_filter(normalized_filter.as_deref(), &a.platform_id) {
                            continue;
                        }
                        let base_detail = match a.platform_id.as_str() {
                            "codex" => "Codex OAuth 账号",
                            "antigravity" => "Antigravity OAuth 账号",
                            _ => "OAuth 账号",
                        };
                        let detail = match a.plan_label.as_deref().filter(|s| !s.trim().is_empty()) {
                            Some(plan) => format!("{base_detail} · {plan}"),
                            None => base_detail.to_string(),
                        };
                        items.push(ExtractedAccountCandidate {
                            id: format!("cc_switch::account::{}", a.id),
                            source_id: source.id.clone(),
                            source_name: source.name.clone(),
                            category: "migration_tool".to_string(),
                            kind: "account".to_string(),
                            platform_id: a.platform_id,
                            label: a.label,
                            detail,
                            status: a.status,
                            reason: a.reason,
                            import_action: "cc_switch_account".to_string(),
                            cc_item_id: Some(a.id),
                            has_api_key: false,
                            source_path: Some(preview.source_label.clone()),
                        });
                    }
                }
            }
            "agy_tools" => {
                if !matches_platform_filter(normalized_filter.as_deref(), "antigravity") {
                    continue;
                }
                if let Ok(preview) = preview_agy_tools_at(agy_dir, existing_accounts) {
                    warnings.extend(preview.warnings);
                    for a in preview.accounts {
                        items.push(ExtractedAccountCandidate {
                            id: format!("agy_tools::{}", a.id),
                            source_id: source.id.clone(),
                            source_name: source.name.clone(),
                            category: "migration_tool".to_string(),
                            kind: "account".to_string(),
                            platform_id: "antigravity".to_string(),
                            label: a.label,
                            detail: a.plan_label.unwrap_or_else(|| "agy-tools 账号索引".to_string()),
                            status: a.status,
                            reason: a.reason,
                            import_action: "agy_tools".to_string(),
                            cc_item_id: Some(a.id),
                            has_api_key: false,
                            source_path: Some(preview.source_label.clone()),
                        });
                    }
                }
            }
            "codex_app" | "codex_cli" | "codex_vscode_ext" => {
                let auth_path = home.join(".codex").join("auth.json");
                let (label, detail) = peek_codex_auth_identity_at(&auth_path).unwrap_or_else(|| {
                    (
                        format!("{}（待导入识别）", source.name),
                        first_path.clone().unwrap_or_default(),
                    )
                });
                items.push(make_local_candidate(
                    source,
                    "codex",
                    label,
                    detail,
                    existing_accounts,
                    if auth_path.exists() {
                        Some(auth_path.to_string_lossy().to_string())
                    } else {
                        first_path
                    },
                ));
            }
            "claude_desktop" | "claude_cli" | "claude_vscode_ext" => {
                let (label, detail) = peek_claude_identity_at(home).unwrap_or_else(|| {
                    (
                        format!("{}（待导入识别）", source.name),
                        first_path.clone().unwrap_or_default(),
                    )
                });
                items.push(make_local_candidate(
                    source,
                    "claude_manager",
                    label,
                    detail,
                    existing_accounts,
                    first_path,
                ));
            }
            "codebuddy_cli" => {
                let auth_file = codebuddy_cli_auth_file(home, local_app);
                if let Some((pid, label, detail)) = peek_codebuddy_cli_identity_at(&auth_file) {
                    if matches_platform_filter(normalized_filter.as_deref(), &pid) {
                        items.push(make_local_candidate(
                            source,
                            &pid,
                            label,
                            detail,
                            existing_accounts,
                            Some(auth_file.to_string_lossy().to_string()),
                        ));
                    }
                }
            }
            "codebuddy_vscode_ext" | "codebuddy_cn_vscode_ext" => {
                let expected_pid = source.platform_id.as_deref().unwrap_or("codebuddy");
                let extracted = probe.probe_codebuddy_vscode_ext();
                if let Some((pid, label, detail, path_str)) = extracted {
                    if pid == expected_pid
                        && matches_platform_filter(normalized_filter.as_deref(), &pid)
                    {
                        items.push(make_local_candidate(
                            source,
                            &pid,
                            label,
                            detail,
                            existing_accounts,
                            Some(path_str),
                        ));
                    }
                } else if matches_platform_filter(normalized_filter.as_deref(), expected_pid) {
                    items.push(make_local_candidate(
                        source,
                        expected_pid,
                        format!("{}（待导入识别）", source.name),
                        first_path.clone().unwrap_or_default(),
                        existing_accounts,
                        first_path,
                    ));
                }
            }
            "copilot_ext" | "copilot_cli" => {
                let mut login: Option<(String, String)> = None;
                for host in ide_host_roots(roaming) {
                    let db = host.join("User").join("globalStorage").join("state.vscdb");
                    if let Some(user) = peek_copilot_vscode_login_readonly(&db) {
                        login = Some((user, db.to_string_lossy().to_string()));
                        break;
                    }
                }
                let (label, detail, sp) = match login {
                    Some((user, path_str)) => (
                        user,
                        "GitHub Copilot 本机登录".to_string(),
                        Some(path_str),
                    ),
                    None => (
                        format!("{}（待导入识别）", source.name),
                        first_path.clone().unwrap_or_default(),
                        first_path,
                    ),
                };
                items.push(make_local_candidate(
                    source,
                    "github-copilot",
                    label,
                    detail,
                    existing_accounts,
                    sp,
                ));
            }
            _ => {
                let pid = source.platform_id.as_deref().unwrap_or("antigravity");
                let found_identity = probe.probe_platform(pid, &source.name);
                let (label, detail) = found_identity.unwrap_or_else(|| {
                    (
                        format!("{}（待导入识别）", source.name),
                        first_path.clone().unwrap_or_default(),
                    )
                });
                items.push(make_local_candidate(
                    source,
                    pid,
                    label,
                    detail,
                    existing_accounts,
                    first_path,
                ));
            }
        }
    }

    items.sort_by_key(|item| category_rank(&item.category));

    UnifiedScanResult {
        platform_filter: normalized_filter,
        items,
        detected_sources,
        warnings,
    }
}

pub fn scan_extractable_accounts_with_probe(
    platform_filter: Option<&str>,
    existing_accounts: &[ExistingAccountRef],
    existing_providers: &[ExistingProviderRef],
    vault_dir: &Path,
    probe: &dyn LiveIdentityProbe,
) -> UnifiedScanResult {
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    let roaming = dirs::config_dir();
    let local_app = dirs::data_local_dir();
    let cc_dir = default_cc_switch_dir();
    let agy_dir = default_agy_tools_dir();
    scan_extractable_accounts_at(
        &home,
        roaming.as_deref(),
        local_app.as_deref(),
        &cc_dir,
        &agy_dir,
        vault_dir,
        platform_filter,
        existing_accounts,
        existing_providers,
        probe,
    )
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
            category: map.remove("category").filter(|s| !s.trim().is_empty()),
            meta: map.remove("meta").filter(|s| !s.trim().is_empty()),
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

    let mut has_category = false;
    let mut has_meta = false;
    if let Ok(mut info_stmt) = conn.prepare("PRAGMA table_info(providers)") {
        if let Ok(cols) = info_stmt.query_map([], |row| row.get::<_, String>(1)) {
            for col in cols.flatten() {
                if col.eq_ignore_ascii_case("category") {
                    has_category = true;
                } else if col.eq_ignore_ascii_case("meta") {
                    has_meta = true;
                }
            }
        }
    }

    let query = if has_category && has_meta {
        "SELECT id, app_type, name, settings_config, website_url, notes, category, meta FROM providers ORDER BY COALESCE(sort_index, 999999), name"
    } else {
        "SELECT id, app_type, name, settings_config, website_url, notes FROM providers ORDER BY COALESCE(sort_index, 999999), name"
    };

    let mut stmt = conn
        .prepare(query)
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
                category: if has_category && has_meta {
                    row.get::<_, Option<String>>(6).ok().flatten()
                } else {
                    None
                },
                meta: if has_category && has_meta {
                    row.get::<_, Option<String>>(7).ok().flatten()
                } else {
                    None
                },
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

fn non_empty_json_str(obj: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn load_cc_switch_oauth_accounts_at(
    cc_dir: Option<&Path>,
    rows: &[ParsedProviderRow],
) -> Vec<ExtractedCcSwitchOAuthAccount> {
    let mut out: Vec<ExtractedCcSwitchOAuthAccount> = Vec::new();
    let mut seen_emails: HashSet<(String, String)> = HashSet::new();

    let mut push_unique = |acct: ExtractedCcSwitchOAuthAccount| {
        let key = (acct.platform_id.to_ascii_lowercase(), acct.email.trim().to_ascii_lowercase());
        if seen_emails.insert(key) {
            out.push(acct);
        }
    };

    if let Some(dir) = cc_dir.filter(|d| d.exists()) {
        // 1. agy_accounts.json — supports BOTH object map and array shapes
        let agy_file = dir.join("agy_accounts.json");
        if agy_file.exists() {
            if let Ok(raw) = fs::read_to_string(&agy_file) {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    let mut entries: Vec<(Option<String>, &Value)> = Vec::new();
                    if let Some(arr) = val.as_array() {
                        for item in arr {
                            entries.push((None, item));
                        }
                    } else if let Some(arr) = val.get("accounts").and_then(Value::as_array) {
                        for item in arr {
                            entries.push((None, item));
                        }
                    } else if let Some(map) = val.get("accounts").and_then(Value::as_object) {
                        for (k, v) in map {
                            entries.push((Some(k.clone()), v));
                        }
                    }
                    for (idx, (map_key, item)) in entries.into_iter().enumerate() {
                        let Some(obj) = item.as_object() else {
                            continue;
                        };
                        let cred = obj.get("credential").and_then(Value::as_object);
                        let tok = cred.and_then(|c| c.get("token")).and_then(Value::as_object);
                        let email = non_empty_json_str(obj, "email")
                            .or_else(|| cred.and_then(|c| non_empty_json_str(c, "id_token_email")));
                        let Some(email) = email else {
                            continue;
                        };
                        let raw_id = map_key
                            .or_else(|| non_empty_json_str(obj, "sub"))
                            .or_else(|| non_empty_json_str(obj, "id"))
                            .unwrap_or_else(|| idx.to_string());
                        let access_token = tok.and_then(|t| non_empty_json_str(t, "access_token"));
                        let refresh_token = tok.and_then(|t| non_empty_json_str(t, "refresh_token"));
                        let expires_in = tok
                            .and_then(|t| t.get("expires_in"))
                            .and_then(Value::as_i64);
                        let requires_reauth = obj
                            .get("requires_reauth")
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let plan_label = non_empty_json_str(obj, "tier")
                            .or_else(|| non_empty_json_str(obj, "plan"));

                        push_unique(ExtractedCcSwitchOAuthAccount {
                            id: format!("cc-agy-{raw_id}"),
                            platform_id: "antigravity".to_string(),
                            email,
                            name: non_empty_json_str(obj, "name"),
                            id_token: None,
                            access_token,
                            refresh_token,
                            expires_in,
                            project_id: non_empty_json_str(obj, "project_id"),
                            org_id: None,
                            plan_label,
                            requires_reauth,
                        });
                    }
                }
            }
        }

        // 2. codex_oauth_auth.json — supports BOTH object map and array shapes
        let codex_file = dir.join("codex_oauth_auth.json");
        if codex_file.exists() {
            if let Ok(raw) = fs::read_to_string(&codex_file) {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    let mut entries: Vec<(Option<String>, &Value)> = Vec::new();
                    if let Some(arr) = val.as_array() {
                        for item in arr {
                            entries.push((None, item));
                        }
                    } else if let Some(arr) = val.get("accounts").and_then(Value::as_array) {
                        for item in arr {
                            entries.push((None, item));
                        }
                    } else if let Some(map) = val.get("accounts").and_then(Value::as_object) {
                        for (k, v) in map {
                            entries.push((Some(k.clone()), v));
                        }
                    } else if val.is_object() {
                        entries.push((None, &val));
                    }
                    for (idx, (map_key, item)) in entries.into_iter().enumerate() {
                        let Some(obj) = item.as_object() else {
                            continue;
                        };
                        let tokens_obj = obj.get("tokens").and_then(Value::as_object);
                        let id_token = non_empty_json_str(obj, "id_token")
                            .or_else(|| tokens_obj.and_then(|t| non_empty_json_str(t, "id_token")));
                        let access_token = non_empty_json_str(obj, "access_token")
                            .or_else(|| tokens_obj.and_then(|t| non_empty_json_str(t, "access_token")));
                        let refresh_token = non_empty_json_str(obj, "refresh_token")
                            .or_else(|| tokens_obj.and_then(|t| non_empty_json_str(t, "refresh_token")));
                        let email = non_empty_json_str(obj, "email")
                            .or_else(|| {
                                obj.get("user")
                                    .and_then(Value::as_object)
                                    .and_then(|u| non_empty_json_str(u, "email"))
                            })
                            .or_else(|| tokens_obj.and_then(|t| non_empty_json_str(t, "email")))
                            .or_else(|| id_token.as_deref().and_then(decode_jwt_email));
                        let Some(email) = email else {
                            continue;
                        };
                        let raw_id = map_key
                            .or_else(|| non_empty_json_str(obj, "id"))
                            .or_else(|| non_empty_json_str(obj, "account_id"))
                            .or_else(|| non_empty_json_str(obj, "chatgpt_account_id"))
                            .unwrap_or_else(|| idx.to_string());

                        push_unique(ExtractedCcSwitchOAuthAccount {
                            id: format!("cc-codex-{raw_id}"),
                            platform_id: "codex".to_string(),
                            email,
                            name: None,
                            id_token,
                            access_token,
                            refresh_token,
                            expires_in: None,
                            project_id: None,
                            org_id: non_empty_json_str(obj, "organization_id"),
                            plan_label: non_empty_json_str(obj, "plan_type"),
                            requires_reauth: false,
                        });
                    }
                }
            }
        }
    }

    // 3. Inline Codex OAuth tokens inside providers.settings_config.auth.tokens
    for row in rows {
        if let Some(inline) = extract_inline_codex_oauth_from_config(row) {
            push_unique(inline);
        }
    }

    out
}

fn read_cc_switch_account_identities(
    cc_dir: Option<&Path>,
    rows: &[ParsedProviderRow],
    existing_accounts: &[ExistingAccountRef],
) -> Vec<MigrationAccountCandidate> {
    let oauth_accounts = load_cc_switch_oauth_accounts_at(cc_dir, rows);
    oauth_accounts
        .into_iter()
        .map(|acct| {
            let lower = acct.email.trim().to_ascii_lowercase();
            let dup = existing_accounts.iter().any(|a| {
                a.platform_id.eq_ignore_ascii_case(&acct.platform_id)
                    && (a
                        .email
                        .as_deref()
                        .map(|e| e.trim().to_ascii_lowercase() == lower)
                        .unwrap_or(false)
                        || a.label
                            .as_deref()
                            .map(|l| l.trim().to_ascii_lowercase() == lower)
                            .unwrap_or(false))
            });
            let can_import_token = match acct.platform_id.as_str() {
                "codex" => {
                    acct.id_token.is_some()
                        && (acct.access_token.is_some() || acct.refresh_token.is_some())
                }
                "antigravity" => acct.refresh_token.is_some() && !acct.requires_reauth,
                _ => false,
            };
            let (status, reason) = if dup {
                (
                    "duplicate",
                    "账号库中已存在同平台同邮箱账号，将默认跳过。",
                )
            } else if can_import_token {
                (
                    "new",
                    "可迁移到账号列表（含 OAuth 凭据，默认不自动切换）。",
                )
            } else {
                (
                    "needs_auth",
                    "缺少有效 OAuth 令牌，导入后需通过官方 OAuth 重新授权。",
                )
            };

            MigrationAccountCandidate {
                id: acct.id,
                platform_id: acct.platform_id,
                label: acct.email.clone(),
                email: Some(acct.email),
                org_id: acct.org_id.or(acct.project_id),
                plan_label: acct.plan_label,
                source: "cc_switch".to_string(),
                status: status.to_string(),
                reason: reason.to_string(),
            }
        })
        .collect()
}

fn classify_provider_candidate(
    row: &ParsedProviderRow,
    existing_providers: &[ExistingProviderRef],
    existing_accounts: &[ExistingAccountRef],
    manifest_providers: &[CustomProviderRecord],
) -> Option<CcSwitchProviderCandidate> {
    let platform_id = map_cc_switch_app_type(&row.app_type)?;
    let fields = extract_provider_fields_detailed(&row.settings_config);
    if extract_inline_codex_oauth_from_config(row).is_some()
        || is_empty_official_placeholder(row, &fields)
    {
        return None;
    }
    let ExtractedProviderConfigFields {
        base_url,
        default_model,
        model_mapping,
        api_key,
        ..
    } = fields;
    let norm_url = normalize_url(&base_url);
    let cc_ref_id = format!("cc_switch_{}", row.id);

    let same_source = manifest_providers
        .iter()
        .find(|p| p.source == "cc_switch" && p.source_id.as_deref() == Some(row.id.as_str()));
    let same_existing_account = existing_accounts.iter().find(|a| {
        if !a.platform_id.eq_ignore_ascii_case(&platform_id) {
            return false;
        }
        if a.id.eq_ignore_ascii_case(&cc_ref_id) {
            return true;
        }
        a.label
            .as_deref()
            .map(|l| l.trim().eq_ignore_ascii_case(row.name.trim()))
            .unwrap_or(false)
            || a.email
                .as_deref()
                .map(|e| e.trim().eq_ignore_ascii_case(row.name.trim()))
                .unwrap_or(false)
    });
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

    let (status, reason) = if same_existing_account.is_some() {
        (
            "duplicate".to_string(),
            "账号列表中已存在同名账号，默认跳过以保证幂等。".to_string(),
        )
    } else if same_source.is_some() || same_existing.is_some() {
        (
            "duplicate".to_string(),
            "已导入过相同供应商配置，默认跳过以保证幂等。".to_string(),
        )
    } else if conflict_existing.is_some() {
        (
            "conflict".to_string(),
            "存在同名但接口地址不同的供应商，请确认跳过或保留副本。".to_string(),
        )
    } else if api_key.is_some() && matches!(platform_id.as_str(), "codex" | "claude_manager") {
        (
            "new".to_string(),
            "可作为真实 API Key 账号导入到账号列表（默认不自动切换）。".to_string(),
        )
    } else {
        (
            "new".to_string(),
            "可迁移（默认不自动启用，也不会向目标地址发探测请求）。".to_string(),
        )
    };

    Some(CcSwitchProviderCandidate {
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
    })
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
        .filter_map(|r| classify_provider_candidate(r, existing_providers, existing_accounts, &manifest.providers))
        .collect();
    let accounts = read_cc_switch_account_identities(acct_dir.as_deref(), &rows, existing_accounts);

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

    for row in &rows {
        if !selected_prov_set.contains(row.id.as_str()) {
            continue;
        }
        let Some(candidate) = classify_provider_candidate(row, existing_providers, existing_accounts, &manifest.providers) else {
            continue;
        };
        if candidate.status == "duplicate" {
            report.existing += 1;
            report.items.push(MigrationItemResult {
                id: row.id.clone(),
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
                id: row.id.clone(),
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
                            id: row.id.clone(),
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
            notes: row.notes.clone(),
            website_url: row.website_url.clone(),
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
            id: row.id.clone(),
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

    for acct in read_cc_switch_account_identities(acct_dir.as_deref(), &rows, existing_accounts) {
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
        fs::create_dir_all(home.join(".vscode").join("extensions").join("google.antigravity-1.0.0")).unwrap();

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
    fn discover_local_tools_detects_codebuddy_qoder_and_vscode_extensions() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let roaming = dir.path().join("roaming");
        let local_app = dir.path().join("local");

        fs::create_dir_all(home.join(".vscode/extensions/openai.chatgpt-1.0.0")).unwrap();
        fs::create_dir_all(home.join(".vscode/extensions/tencent-cloud.coding-copilot-2.0.0")).unwrap();
        fs::create_dir_all(home.join(".vscode/extensions/tongyi.lingma-1.2.3")).unwrap();
        fs::create_dir_all(home.join(".vscode-insiders/extensions/anthropic.claude-code-0.9.0")).unwrap();
        fs::create_dir_all(roaming.join("QoderCN")).unwrap();

        let cb_cli = codebuddy_cli_auth_file(&home, Some(&local_app));
        fs::create_dir_all(cb_cli.parent().unwrap()).unwrap();
        fs::write(&cb_cli, r#"{"account":{"email":"cb@example.com"},"auth":{"domain":"www.codebuddy.cn"}}"#).unwrap();

        let found = discover_local_tools_at(&home, Some(&roaming), Some(&local_app));
        assert!(found.iter().find(|x| x.id == "codex_vscode_ext").unwrap().detected);
        assert!(found.iter().find(|x| x.id == "claude_vscode_ext").unwrap().detected);
        assert!(found.iter().find(|x| x.id == "codebuddy_vscode_ext").unwrap().detected);
        assert!(found.iter().find(|x| x.id == "qoder_vscode_ext").unwrap().detected);
        assert!(found.iter().find(|x| x.id == "codebuddy_cli").unwrap().detected);
        assert!(found.iter().find(|x| x.id == "qoder_cn").unwrap().detected);
        // Copilot extension was NOT installed -> must NOT falsely detect!
        assert!(!found.iter().find(|x| x.id == "copilot_ext").unwrap().detected);
    }

    #[test]
    fn scan_extractable_accounts_orders_categories_scopes_by_platform_and_hides_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let roaming = dir.path().join("roaming");
        let local_app = dir.path().join("local");
        let cc_dir = home.join(".cc-switch");
        let agy_dir = home.join(".antigravity_tools");
        let vault_dir = dir.path().join("vault");

        fs::create_dir_all(home.join(".codex")).unwrap();
        let synth_codex_key = "sk-synth-codex-secret-7777";
        fs::write(
            home.join(".codex/auth.json"),
            format!(r#"{{"tokens":{{"email":"codex@example.com"}},"OPENAI_API_KEY":"{synth_codex_key}"}}"#),
        ).unwrap();

        fs::create_dir_all(home.join(".claude")).unwrap();
        fs::write(
            home.join(".claude.json"),
            r#"{"oauthAccount":{"emailAddress":"claude@example.com"}}"#,
        ).unwrap();

        fs::create_dir_all(home.join(".vscode/extensions/openai.chatgpt-1.0.0")).unwrap();
        fs::create_dir_all(roaming.join("Cursor")).unwrap();

        let cb_cli = codebuddy_cli_auth_file(&home, Some(&local_app));
        fs::create_dir_all(cb_cli.parent().unwrap()).unwrap();
        let synth_cb_token = "cb-synth-token-8888";
        fs::write(
            &cb_cli,
            format!(r#"{{"account":{{"email":"cb@example.com"}},"auth":{{"domain":"www.codebuddy.cn","accessToken":"{synth_cb_token}"}}}}"#),
        ).unwrap();

        fs::create_dir_all(&cc_dir).unwrap();
        let db = cc_dir.join("cc-switch.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute(
            "CREATE TABLE providers (id TEXT PRIMARY KEY, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT, notes TEXT, sort_index INTEGER)",
            [],
        ).unwrap();
        let synth_cc_key = "sk-synth-cc-secret-9999";
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "cc-cx", "codex", "CodexRelay",
                format!(r#"{{"OPENAI_BASE_URL":"https://codex.example.com/v1","OPENAI_API_KEY":"{synth_cc_key}"}}"#),
                "", "", 1
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "cc-cl", "claude", "ClaudeRelay",
                r#"{"env":{"ANTHROPIC_BASE_URL":"https://claude.example.com/v1"}}"#,
                "", "", 2
            ],
        ).unwrap();
        drop(conn);

        fs::create_dir_all(agy_dir.join("accounts")).unwrap();
        fs::write(
            agy_dir.join("accounts.json"),
            r#"{"accounts":[{"id":"ag-1","email":"agy@example.com"}]}"#,
        ).unwrap();

        // 1. Unfiltered scan: strict order desktop_app -> cli -> ide_extension -> migration_tool, ZERO secrets
        let all_scan = scan_extractable_accounts_at(
            &home, Some(&roaming), Some(&local_app),
            &cc_dir, &agy_dir, &vault_dir,
            None, &[], &[], &NoopIdentityProbe,
        );
        let serialized = serde_json::to_string(&all_scan).unwrap();
        assert!(!serialized.contains(synth_codex_key));
        assert!(!serialized.contains(synth_cb_token));
        assert!(!serialized.contains(synth_cc_key));

        let ranks: Vec<u8> = all_scan.items.iter().map(|i| category_rank(&i.category)).collect();
        let mut sorted_ranks = ranks.clone();
        sorted_ranks.sort();
        assert_eq!(ranks, sorted_ranks, "Items must be ordered desktop_app -> cli -> ide_extension -> migration_tool");
        assert!(all_scan.items.iter().any(|i| i.platform_id == "codebuddy_cn" && i.label == "cb@example.com"));

        // 2. Scoped scan ("codex"): ONLY codex items!
        let codex_scan = scan_extractable_accounts_at(
            &home, Some(&roaming), Some(&local_app),
            &cc_dir, &agy_dir, &vault_dir,
            Some("codex"), &[], &[], &NoopIdentityProbe,
        );
        assert!(!codex_scan.items.is_empty());
        assert!(codex_scan.items.iter().all(|i| i.platform_id == "codex"), "Scoped scan leaked non-codex items!");
        assert!(codex_scan.items.iter().any(|i| i.source_id == "codex_cli" && i.label == "codex@example.com"));
        assert!(codex_scan.items.iter().any(|i| i.source_id == "codex_vscode_ext"));
        assert!(codex_scan.items.iter().any(|i| i.source_id == "cc_switch" && i.label == "CodexRelay"));
        assert!(!codex_scan.items.iter().any(|i| i.source_id == "agy_tools"));
        assert!(!codex_scan.items.iter().any(|i| i.label == "ClaudeRelay"));
    }

    #[test]
    fn matches_platform_filter_handles_antigravity_alias() {
        assert!(matches_platform_filter(None, "codex"));
        assert!(matches_platform_filter(Some("all"), "cursor"));
        assert!(matches_platform_filter(Some("codex"), "codex"));
        assert!(!matches_platform_filter(Some("codex"), "claude_manager"));
        assert!(matches_platform_filter(Some("antigravity"), "antigravity_ide"));
        assert!(matches_platform_filter(Some("antigravity_ide"), "antigravity"));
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
            label: None,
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

    #[test]
    fn load_cc_switch_provider_payloads_extracts_metadata_without_leaking_secrets_into_extra_env() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("cc-switch.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute(
            "CREATE TABLE providers (id TEXT PRIMARY KEY, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT, notes TEXT, sort_index INTEGER)",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "cl-1", "claude", "RelayClaude",
                r#"{"env":{"ANTHROPIC_BASE_URL":"https://relay.example.com/v1","ANTHROPIC_AUTH_TOKEN":"sk-synth-secret-1111","ANTHROPIC_MODEL":"claude-sonnet-4-5","ANTHROPIC_DEFAULT_HAIKU_MODEL":"claude-haiku-4-5","CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC":"1"}}"#,
                "https://relay.example.com", "note", 1
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "cx-1", "codex", "RelayCodex",
                r#"{"OPENAI_API_KEY":"sk-synth-codex-2222","config":"base_url = \"https://cx.example.com/v1\"\nmodel = \"gpt-5\"\nwire_api = \"chat_completions\""}"#,
                "", "", 2
            ],
        ).unwrap();
        drop(conn);

        let (payloads, _) = load_cc_switch_provider_payloads(Some(&db), dir.path()).unwrap();
        assert_eq!(payloads.len(), 2);

        let cl = payloads.iter().find(|p| p.id == "cl-1").unwrap();
        assert_eq!(cl.platform_id, "claude_manager");
        assert_eq!(cl.api_key_field.as_deref(), Some("ANTHROPIC_AUTH_TOKEN"));
        assert_eq!(cl.api_key.as_deref(), Some("sk-synth-secret-1111"));
        assert_eq!(cl.extra_env.get("ANTHROPIC_MODEL").map(String::as_str), Some("claude-sonnet-4-5"));
        assert_eq!(cl.extra_env.get("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC").map(String::as_str), Some("1"));
        assert!(!cl.extra_env.contains_key("ANTHROPIC_AUTH_TOKEN"));
        assert!(!cl.extra_env.contains_key("ANTHROPIC_BASE_URL"));

        let cx = payloads.iter().find(|p| p.id == "cx-1").unwrap();
        assert_eq!(cx.platform_id, "codex");
        assert_eq!(cx.base_url, "https://cx.example.com/v1");
        assert_eq!(cx.default_model, "gpt-5");
        assert_eq!(cx.wire_api.as_deref(), Some("chat_completions"));
    }

    #[test]
    fn scan_classifies_keyed_cc_switch_codex_claude_as_accounts_and_dedups_by_label() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let cc_dir = home.join(".cc-switch");
        let agy_dir = home.join(".antigravity_tools");
        let vault_dir = dir.path().join("vault");
        fs::create_dir_all(&cc_dir).unwrap();

        let db = cc_dir.join("cc-switch.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute(
            "CREATE TABLE providers (id TEXT PRIMARY KEY, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT, notes TEXT, sort_index INTEGER)",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "cx-key", "codex", "KeyedCodex",
                r#"{"OPENAI_BASE_URL":"https://cx.example.com/v1","OPENAI_API_KEY":"sk-synth-cx"}"#,
                "", "", 1
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "cl-nokey", "claude", "NoKeyClaude",
                r#"{"env":{"ANTHROPIC_BASE_URL":"https://cl.example.com/v1"}}"#,
                "", "", 2
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "gm-key", "gemini", "KeyedGemini",
                r#"{"GEMINI_API_BASE":"https://gm.example.com","GEMINI_API_KEY":"sk-synth-gm"}"#,
                "", "", 3
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                "cl-dup", "claude", "ExistingRelay",
                r#"{"env":{"ANTHROPIC_BASE_URL":"https://dup.example.com/v1","ANTHROPIC_API_KEY":"sk-synth-dup"}}"#,
                "", "", 4
            ],
        ).unwrap();
        drop(conn);

        let existing_accounts = vec![ExistingAccountRef {
            id: "claude_apikey_1".into(),
            platform_id: "claude_manager".into(),
            email: Some("ExistingRelay".into()),
            label: Some("ExistingRelay".into()),
            org_id: None,
        }];

        let scan = scan_extractable_accounts_at(
            &home, None, None, &cc_dir, &agy_dir, &vault_dir,
            None, &existing_accounts, &[], &NoopIdentityProbe,
        );
        let by_label = |label: &str| scan.items.iter().find(|i| i.label == label).unwrap();
        assert_eq!(by_label("KeyedCodex").kind, "account");
        assert_eq!(by_label("KeyedCodex").status, "new");
        assert_eq!(by_label("NoKeyClaude").kind, "provider");
        assert_eq!(by_label("KeyedGemini").kind, "provider");
        assert_eq!(by_label("ExistingRelay").kind, "account");
        assert_eq!(by_label("ExistingRelay").status, "duplicate");
    }

    #[test]
    fn cc_switch_real_schema_detects_oauth_maps_inline_tokens_and_filters_placeholders() {
        use base64::Engine;
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let cc_dir = home.join(".cc-switch");
        let agy_dir = home.join(".antigravity_tools");
        let vault_dir = dir.path().join("vault");
        fs::create_dir_all(&cc_dir).unwrap();

        let fake_payload = base64::engine::general_purpose::URL_SAFE_NO_PAD
            .encode(br#"{"email":"inline-codex@example.com"}"#);
        let fake_id_token = format!("hdr.{fake_payload}.sig");

        fs::write(
            cc_dir.join("codex_oauth_auth.json"),
            r#"{
              "version": 1,
              "accounts": {
                "uuid-1": {
                  "account_id": "uuid-1",
                  "email": "oauth-codex@example.com",
                  "id_token": "hdr.eyJlbWFpbCI6Im9hdXRoLWNvZGV4QGV4YW1wbGUuY29tIn0.sig",
                  "refresh_token": "rt-synth-codex-secret-111"
                }
              }
            }"#,
        ).unwrap();

        fs::write(
            cc_dir.join("agy_accounts.json"),
            r#"{
              "version": 1,
              "accounts": {
                "sub-1": {
                  "sub": "sub-1",
                  "email": "oauth-agy@example.com",
                  "name": "AgyUser",
                  "credential": {
                    "token": {
                      "access_token": "at-synth-agy-secret-222",
                      "refresh_token": "rt-synth-agy-secret-333",
                      "expires_in": 3600
                    }
                  },
                  "requires_reauth": false
                }
              }
            }"#,
        ).unwrap();

        let db = cc_dir.join("cc-switch.db");
        let conn = Connection::open(&db).unwrap();
        conn.execute(
            "CREATE TABLE providers (id TEXT PRIMARY KEY, app_type TEXT, name TEXT, settings_config TEXT, website_url TEXT, notes TEXT, sort_index INTEGER, category TEXT, meta TEXT)",
            [],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                "default", "codex", "default",
                format!(r#"{{"auth":{{"tokens":{{"id_token":"{fake_id_token}","refresh_token":"rt-synth-inline-444"}}}},"config":""}}"#),
                "", "", 1, "official", r#"{"commonConfigEnabled":true}"#
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                "codex-official-acct-1", "codex", "OpenAI Official (oauth-codex@example.com)",
                r#"{"auth":{},"config":""}"#,
                "", "", 2, "official", r#"{"authBinding":{"source":"codex_oauth","accountId":"uuid-1"}}"#
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                "agy-official-acct-1", "agy", "Antigravity (oauth-agy@example.com)",
                r#"{"env":{},"config":{}}"#,
                "", "", 3, "official", r#"{"authBinding":{"source":"agy","accountId":"sub-1"}}"#
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                "claude-official", "claude", "Claude Official",
                r#"{"env":{}}"#,
                "", "", 4, "official", "{}"
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                "gemini-official", "gemini", "Google Official",
                r#"{"env":{},"config":{}}"#,
                "", "", 5, "official", "{}"
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                "pi-1", "pi", "workbuddy-pi",
                r#"{"baseUrl":"https://pi.example.com","apiKey":"sk-synth-pi-555"}"#,
                "", "", 6, "custom", "{}"
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                "oc-1", "opencode", "llama.cpp Local",
                r#"{"options":{"baseURL":"http://127.0.0.1:8080/v1"}}"#,
                "", "", 7, None::<&str>, "{}"
            ],
        ).unwrap();
        conn.execute(
            "INSERT INTO providers VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            rusqlite::params![
                "cx-real-api", "codex", "workbuddy-aliyun",
                r#"{"auth":{"OPENAI_API_KEY":"sk-synth-wb-666"},"config":"base_url = \"https://wb.example.com/v1\""}"#,
                "", "", 8, None::<&str>, "{}"
            ],
        ).unwrap();
        drop(conn);

        let scan = scan_extractable_accounts_at(
            &home, None, None, &cc_dir, &agy_dir, &vault_dir,
            None, &[], &[], &NoopIdentityProbe,
        );
        let serialized = serde_json::to_string(&scan).unwrap();
        assert!(!serialized.contains("rt-synth-codex-secret-111"));
        assert!(!serialized.contains("at-synth-agy-secret-222"));
        assert!(!serialized.contains("rt-synth-agy-secret-333"));
        assert!(!serialized.contains("rt-synth-inline-444"));
        assert!(!serialized.contains("sk-synth-wb-666"));
        assert!(!serialized.contains("sk-synth-pi-555"));

        // NO fake official placeholders or unsupported apps!
        assert!(!scan.items.iter().any(|i| i.label.contains("Claude Official")));
        assert!(!scan.items.iter().any(|i| i.label.contains("Google Official")));
        assert!(!scan.items.iter().any(|i| i.label.contains("OpenAI Official (")));
        assert!(!scan.items.iter().any(|i| i.label.contains("Antigravity (")));
        assert!(!scan.items.iter().any(|i| i.label == "workbuddy-pi"));
        assert!(!scan.items.iter().any(|i| i.label == "llama.cpp Local"));

        // Real OAuth accounts extracted cleanly as `account` with `cc_switch_account`
        let codex_oauth = scan.items.iter().find(|i| i.label == "oauth-codex@example.com").unwrap();
        assert_eq!(codex_oauth.platform_id, "codex");
        assert_eq!(codex_oauth.kind, "account");
        assert_eq!(codex_oauth.import_action, "cc_switch_account");
        assert_eq!(codex_oauth.status, "new");

        let codex_inline = scan.items.iter().find(|i| i.label == "inline-codex@example.com").unwrap();
        assert_eq!(codex_inline.platform_id, "codex");
        assert_eq!(codex_inline.kind, "account");
        assert_eq!(codex_inline.import_action, "cc_switch_account");
        assert_eq!(codex_inline.status, "new");

        let agy_oauth = scan.items.iter().find(|i| i.label == "oauth-agy@example.com").unwrap();
        assert_eq!(agy_oauth.platform_id, "antigravity");
        assert_eq!(agy_oauth.kind, "account");
        assert_eq!(agy_oauth.import_action, "cc_switch_account");
        assert_eq!(agy_oauth.status, "new");

        // Real keyed Codex API provider still extracted as `account` with `cc_switch_provider`
        let wb = scan.items.iter().find(|i| i.label == "workbuddy-aliyun").unwrap();
        assert_eq!(wb.platform_id, "codex");
        assert_eq!(wb.kind, "account");
        assert_eq!(wb.import_action, "cc_switch_provider");
    }
}
