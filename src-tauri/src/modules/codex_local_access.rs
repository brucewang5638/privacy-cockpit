//! Disabled stub for archived `codex_local_access` (local AI Relay gateway moved to `legacy-bak/`).
//! Per-account egress IP control now lives inside `privacy_cockpit_core::account_egress`.
#![allow(dead_code, unused_variables, unused_imports)]

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::AppHandle;
use toml_edit::Document;

use crate::models::codex::{
    CodexAccount, CodexAppSpeed, CodexExperimentalModelDefinition, CodexModelConfigApiService,
    CodexQuickConfig, CodexQuota,
};
use crate::models::instance::CodexInstanceModelRouting;
pub use crate::models::codex_local_access::{
    AcpLaunchSettings, AcpPoolModel, CodexLocalAccessAccountModelRule,
    CodexLocalAccessAppendAccountsResult, CodexLocalAccessCapabilityFallbackConfig,
    CodexLocalAccessCollection, CodexLocalAccessCustomRoutingRule, CodexLocalAccessGatewayMode,
    CodexLocalAccessModelAlias, CodexLocalAccessModelPricing, CodexLocalAccessMultiAgentConfig,
    CodexLocalAccessRoutingStrategy, CodexLocalAccessServiceMember,
    CodexLocalAccessServiceTierAdaptation, CodexLocalAccessState,
};

pub const ACP_CODEX_INSTRUCTIONS: &str = "You are a coding assistant in Codex. Follow the user and project instructions. Use Codex tools for local workspace actions. Codex handles permissions and approvals.

For substantial multi-step tasks, send a brief progress message in the user's language before the first tool call explaining what you will check or do. \
As work progresses, share useful findings, changes of plan, or a short update during longer stretches of work. \
Use ordinary assistant text between tool calls and continue working without waiting for a reply. \
Summarize verified progress and the next step. Group related actions and avoid narrating each command, repeating updates, or exposing private reasoning. \
Skip progress messages for simple requests, strict output formats, or when the user asks for only the final answer.";
pub const SERVICE_ENABLE_REQUIRED: &str = "AI 中转站功能已移除";
pub const MODEL_PROVIDER_CHAT_TEST_CANCELLED_ERROR: &str = "MODEL_PROVIDER_CHAT_TEST_CANCELLED";

static SPEED_SAVE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) fn api_service_speed_save_lock() -> &'static tokio::sync::Mutex<()> {
    &SPEED_SAVE_LOCK
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct SshApiService {
    pub(crate) port: u16,
    pub(crate) api_key: String,
    pub(crate) supports_websockets: bool,
    pub(crate) catalog_modified: Option<std::time::SystemTime>,
}

impl SshApiService {
    pub(crate) fn remote_account(&self, _remote_port: u16) -> CodexAccount {
        unreachable!("AI 中转站功能已移除")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ApiServicePoolWindowSum {
    pub key: String,
    pub label: String,
    pub percentage: i32,
    pub window_minutes: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct ApiServiceMenuBarQuota {
    pub remaining_percent: Option<i32>,
    pub windows: Vec<ApiServicePoolWindowSum>,
    pub account_count: usize,
}

#[derive(Debug, Clone)]
pub(crate) struct ProviderGatewayModelSlot {
    pub(crate) client_model: String,
    pub(crate) upstream_model: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AcpLaunchPlatform {
    Workbuddy,
    Antigravity,
}

impl AcpLaunchPlatform {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::Workbuddy => "WorkBuddy",
            Self::Antigravity => "Antigravity",
        }
    }
    pub(crate) fn slug(self) -> &'static str {
        match self {
            Self::Workbuddy => "workbuddy",
            Self::Antigravity => "antigravity",
        }
    }
    pub(crate) fn kind(self) -> &'static str {
        match self {
            Self::Workbuddy => "workbuddy_acp",
            Self::Antigravity => "antigravity_acp",
        }
    }
    pub(crate) fn account_id(self, source: &str) -> String {
        format!(
            "codex_{}_{:x}",
            self.slug(),
            md5::compute(source.trim().as_bytes())
        )
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AcpLaunchPreview {
    pub models: Vec<AcpPoolModel>,
    pub settings: AcpLaunchSettings,
}

#[derive(Debug, Clone)]
pub struct CodexModelProviderGatewayChatTestRequest {
    pub run_id: String,
    pub provider_id: String,
    pub provider_name: String,
    pub base_url: String,
    pub api_key_id: Option<String>,
    pub api_key_name: Option<String>,
    pub api_key: String,
    pub wire_api: String,
    pub auth_scheme: Option<String>,
    pub model_catalog: Vec<String>,
    pub model_id: String,
    pub prompt: String,
}

#[derive(Debug, Clone)]
pub struct CodexModelProviderGatewayChatTestResult {
    pub duration_ms: u64,
    pub first_text_ms: Option<u64>,
    pub reply: String,
}

pub(crate) mod wsl {
    pub(crate) fn is_wsl_path(_path: &str) -> bool {
        false
    }
    pub(crate) fn cancel_pending() {}
}

pub const PELICAN_DELIVERY_INSTRUCTIONS: &str = "";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PelicanChatOutput {
    pub uses_official_authorization: bool,
    pub reply: String,
    pub usage: Option<Value>,
    pub response_id: Option<String>,
    pub response_model: Option<String>,
    pub quota: Option<PelicanQuotaSnapshot>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PelicanQuotaSnapshot {
    pub used_percent: f64,
    pub remaining_percent: i32,
    pub window_minutes: Option<i64>,
    pub reset_at: Option<i64>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct PelicanFingerprintAccount;
impl PelicanFingerprintAccount {
    pub(crate) fn independent(&self) -> bool {
        false
    }
    pub(crate) fn quota(&self, _response: &reqwest::Response) -> Option<PelicanQuotaSnapshot> {
        None
    }
    pub(crate) async fn send(
        &self,
        _body: &Value,
    ) -> Result<(reqwest::Response, Instant), String> {
        Err(SERVICE_ENABLE_REQUIRED.to_string())
    }
}

pub(crate) async fn prepare_pelican_fingerprint(
    _account_id: &str,
) -> Result<PelicanFingerprintAccount, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub fn pelican_quota_snapshot_from_codex_quota(
    _quota: &CodexQuota,
) -> Option<PelicanQuotaSnapshot> {
    None
}

pub async fn run_pelican_chat(
    _account_id: &str,
    _model: &str,
    _effort: &str,
    _prompt: &str,
    _cancel: tokio::sync::watch::Receiver<bool>,
    _on_delta: impl Fn(String) + Send + Sync + 'static,
) -> Result<PelicanChatOutput, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub async fn run_pelican_provider_chat(
    _request: CodexModelProviderGatewayChatTestRequest,
    _effort: String,
    _cancel: tokio::sync::watch::Receiver<bool>,
    _on_delta: impl Fn(String) + Send + Sync + 'static,
) -> Result<PelicanChatOutput, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub(crate) fn provider_model_slots_for_account(
    account: &CodexAccount,
    models: &[String],
) -> Vec<ProviderGatewayModelSlot> {
    if !crate::modules::codex_account::account_uses_raw_provider_model_ids(account) {
        return allocate_provider_model_slots(models);
    }
    raw_provider_model_slots(models)
}

pub(crate) fn system_proxy_url_for_target(_target_url: &str) -> Option<String> {
    None
}

pub fn is_local_access_runtime_account_id(account_id: &str) -> bool {
    account_id.trim() == "codex_local_access_runtime"
}

pub(crate) fn is_cockpit_managed_local_access_config(_config_text: &str) -> bool {
    false
}

pub(crate) fn native_api_running() -> bool {
    false
}

pub fn account_requires_bound_oauth_local_gateway(_account: &CodexAccount) -> bool {
    false
}

pub fn account_requires_provider_gateway(_account: &CodexAccount) -> bool {
    false
}

pub(crate) fn api_service_collection_has_accounts() -> bool {
    false
}

pub fn collection_contains_account(_account_id: &str) -> bool {
    false
}

pub(crate) async fn configured_service_members(
) -> Result<Vec<CodexLocalAccessServiceMember>, String> {
    Ok(Vec::new())
}

pub(crate) fn api_service_refreshable_account_ids() -> Vec<String> {
    Vec::new()
}

pub async fn append_local_access_accounts(
    _account_ids: Vec<String>,
) -> Result<CodexLocalAccessAppendAccountsResult, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub async fn remove_local_access_account(
    _account_id: &str,
) -> Result<CodexLocalAccessState, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub(crate) async fn remove_local_access_members(
    _account_ids: &[String],
) -> Result<(CodexLocalAccessState, Vec<String>), String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub async fn remove_deleted_accounts_from_local_access_pool(
    _account_ids: &[String],
) -> Result<(), String> {
    Ok(())
}

pub(crate) async fn delete_recycled_account_with_preferences(
    _recycle_id: String,
) -> Result<(), String> {
    Ok(())
}

pub fn replace_account_references_after_key_edit(
    _old_id: &str,
    _new_id: &str,
) -> Result<(), String> {
    Ok(())
}

pub fn notify_account_credentials_updated(_account: &CodexAccount) {}

pub(crate) fn notify_gateway_key_account_restored(_account: &CodexAccount) {}

pub(crate) async fn clear_native_quota_cooldown_after_refresh(
    _account_id: &str,
    _quota: &CodexQuota,
    _query_started: Instant,
) {
}

pub async fn reevaluate_bound_oauth_quota_reserve_after_refresh(
    _account_id: &str,
    _refresh_succeeded: bool,
) {
}

pub(crate) fn confirm_gateway_quota_refresh(
    _account_id: &str,
    _quota: &CodexQuota,
    _started: Instant,
) {
}

pub(crate) fn invalidate_codex_model_cache(_profile_dir: &Path) -> Result<(), String> {
    Ok(())
}

pub(crate) fn emit_local_access_state_updated() {}

pub async fn restore_local_access_gateway() {}

pub async fn restore_instance_gateways_on_startup() {}

pub async fn shutdown_local_access_gateway_for_app_exit() {}

pub(crate) fn release_detached_acp_gateways(_detached: Vec<(PathBuf, String)>) {}

pub async fn release_instance_gateway_for_profile(_profile_dir: &Path) -> Result<(), String> {
    Ok(())
}

pub async fn stop_provider_gateways_for_profile(_profile_dir: &Path) {}

pub fn profile_uses_mixed_model_gateway(_profile_dir: &Path) -> Result<bool, String> {
    Ok(false)
}

pub(crate) fn profile_uses_provider_gateway_account(
    _profile_dir: &Path,
    _account_id: &str,
) -> bool {
    false
}

pub(crate) fn profile_declares_provider_gateway_model(_profile_dir: &Path, _model: &str) -> bool {
    false
}

pub async fn mixed_model_gateway_runtime_is_healthy(_profile_dir: &Path) -> bool {
    false
}

pub async fn mixed_model_gateway_runtime_is_managed(_profile_dir: &Path) -> bool {
    false
}

pub(crate) async fn fallback_mixed_model_gateway_if_current(
    _profile_dir: &Path,
    _is_current: impl Fn() -> bool,
) -> Result<(), String> {
    Ok(())
}

pub fn restore_mixed_model_gateway_profile(_profile_dir: &Path) -> Result<bool, String> {
    Ok(false)
}

pub async fn ensure_bound_oauth_local_gateway_for_dir(
    _profile_dir: &Path,
    _account_id: &str,
) -> Result<(), String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub async fn ensure_mixed_model_gateway_for_dir(
    _profile_dir: &Path,
    _oauth_account_id: &str,
    _routing: &CodexInstanceModelRouting,
) -> Result<(), String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub(crate) async fn ensure_mixed_model_gateway_for_dir_if_current(
    _profile_dir: &Path,
    _oauth_account_id: &str,
    _routing: &CodexInstanceModelRouting,
    _is_current: impl Fn() -> bool,
) -> Result<(), String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub(crate) async fn ensure_provider_gateway_for_account(
    _profile_dir: &Path,
    _account: &CodexAccount,
) -> Result<(), String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub async fn ensure_provider_gateway_for_dir(
    _profile_dir: &Path,
    _account_id: &str,
) -> Result<(), String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub async fn activate_provider_gateway_for_dir(
    _profile_dir: &Path,
    _account_id: &str,
) -> Result<(), String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub(crate) async fn activate_provider_gateway_for_dir_with_prepared_oauth(
    _profile_dir: &Path,
    _account_id: &str,
    _prepared_oauth: Option<&CodexAccount>,
) -> Result<(), String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub(crate) async fn prepare_bound_service_launch(_enable: bool) -> Result<(), String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub async fn prepare_local_access_for_bound_profile_dir(
    _profile_dir: &Path,
) -> Result<bool, String> {
    Ok(false)
}

pub(crate) async fn bound_oauth_account_id_for_instance_start() -> Result<Option<String>, String> {
    Ok(None)
}

pub(crate) fn bound_oauth_prediction_route_matches(
    _provider_id: &str,
    _base_url: &str,
    _bearer: &str,
) -> bool {
    false
}

pub(crate) async fn client_proxy_bound_oauth_account_id() -> Result<Option<String>, String> {
    Ok(None)
}

pub(crate) fn profile_binding_oauth(_binding: Option<&str>, _profile: &Path) -> Option<String> {
    None
}

pub(crate) async fn running_api_service_connection() -> Option<(String, String)> {
    None
}

pub(crate) async fn running_api_service_for_ssh() -> Option<SshApiService> {
    None
}

pub(crate) fn menu_bar_api_service_quota() -> ApiServiceMenuBarQuota {
    ApiServiceMenuBarQuota::default()
}

pub(crate) fn api_service_model_catalog_for_ssh() -> Result<Option<String>, String> {
    Ok(None)
}

pub(crate) fn api_service_preview_model_definitions(
    _profile_dir: &Path,
) -> Option<Vec<CodexExperimentalModelDefinition>> {
    None
}

pub(crate) fn build_official_template_mapped_catalog_json(
    _slots: &[ProviderGatewayModelSlot],
    _official_catalog_json: &str,
) -> Result<String, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub(crate) fn build_provider_model_catalog_json(
    slots: &[ProviderGatewayModelSlot],
) -> Result<String, String> {
    const AUTO_REVIEW: &str = "codex-auto-review";
    let mut model_ids = slots
        .iter()
        .map(|slot| slot.client_model.clone())
        .collect::<Vec<_>>();
    if !model_ids
        .iter()
        .any(|model| model.eq_ignore_ascii_case(AUTO_REVIEW))
    {
        model_ids.push(AUTO_REVIEW.to_string());
    }
    let mut client_models =
        crate::modules::codex_protocol::build_codex_client_models_response(&model_ids);
    if let Some(models) = client_models
        .get_mut("models")
        .and_then(Value::as_array_mut)
    {
        for model in models {
            let Some(slug) = model
                .get("slug")
                .and_then(Value::as_str)
                .map(str::to_string)
            else {
                continue;
            };
            let Some(slot) = slots
                .iter()
                .find(|slot| slot.client_model.eq_ignore_ascii_case(&slug))
            else {
                continue;
            };
            let Some(object) = model.as_object_mut() else {
                continue;
            };
            object.insert(
                "display_name".to_string(),
                Value::String(slot.upstream_model.clone()),
            );
            object.insert(
                "description".to_string(),
                Value::String(slot.upstream_model.clone()),
            );
            if !slug.eq_ignore_ascii_case(AUTO_REVIEW) {
                object.insert("visibility".to_string(), Value::String("list".to_string()));
            }
        }
    }
    serde_json::to_string_pretty(&client_models)
        .map_err(|e| format!("序列化供应商模型目录失败: {e}"))
}

pub(crate) fn overlay_rendered_pool_models_on_experimental_catalog(
    _profile_dir: &Path,
    models: Vec<CodexExperimentalModelDefinition>,
) -> Vec<CodexExperimentalModelDefinition> {
    models
}

pub(crate) fn apply_attached_catalog_route_capabilities(
    _doc: &Document,
    _catalog: &mut Value,
    _custom_models: Option<&[CodexExperimentalModelDefinition]>,
) -> Result<(), String> {
    Ok(())
}

pub(crate) fn apply_provider_gateway_catalog_reset_defaults(
    _profile_dir: &Path,
    _account: &CodexAccount,
    _config: &mut CodexQuickConfig,
) -> Result<(), String> {
    Ok(())
}

pub fn cleanup_provider_gateway_profile_model_overrides(
    _profile_dir: &Path,
) -> Result<(), String> {
    Ok(())
}

pub(crate) fn decorate_account_catalog_context_windows(
    catalog_json: &str,
    _slots: &[ProviderGatewayModelSlot],
    _account: &CodexAccount,
    _default_window: Option<i64>,
) -> Result<String, String> {
    Ok(catalog_json.to_owned())
}

pub(crate) fn read_file_model_context_window(_path: &Path) -> Option<i64> {
    None
}

pub(crate) fn read_toml_model_context_window(_doc: &Document) -> Option<i64> {
    None
}

pub(crate) fn remote_catalog_for_account(_account: &CodexAccount) -> Option<Value> {
    None
}

fn is_loopback_realtime_sideband_url(raw: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(raw.trim()) else {
        return false;
    };
    matches!(parsed.scheme(), "http" | "https" | "ws" | "wss")
        && matches!(
            parsed.host_str().map(|h| h.to_ascii_lowercase()).as_deref(),
            Some("localhost" | "127.0.0.1" | "::1" | "[::1]")
        )
}

fn loopback_realtime_urls_match(a: &str, b: &str) -> bool {
    if a.trim_end_matches('/') == b.trim_end_matches('/') {
        return true;
    }
    let (Ok(mut left), Ok(right)) = (reqwest::Url::parse(a), reqwest::Url::parse(b)) else {
        return false;
    };
    matches!(left.host_str(), Some("localhost" | "127.0.0.1"))
        && matches!(right.host_str(), Some("localhost" | "127.0.0.1"))
        && left.set_host(right.host_str()).is_ok()
        && left.as_str().trim_end_matches('/') == right.as_str().trim_end_matches('/')
}

fn recorded_takeover_realtime_base(profile_dir: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(profile_dir.join(".cockpit_api_takeover.json")).ok()?;
    let val: Value = serde_json::from_str(&raw).ok()?;
    val.get("managed_realtime_ws_base_url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn provider_header_value(provider: &toml_edit::Table, header_name: &str) -> Option<toml_edit::Value> {
    let headers = provider.get("http_headers")?.as_table_like()?;
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(header_name))
        .and_then(|(_, item)| item.as_value().cloned())
}

fn managed_realtime_sideband_matches(doc: &Document, base: &str) -> bool {
    doc.get("experimental_realtime_webrtc_call_base_url").is_none()
        && is_loopback_realtime_sideband_url(base)
        && doc
            .get("experimental_realtime_ws_base_url")
            .and_then(|item| item.as_str())
            .is_some_and(|sideband| loopback_realtime_urls_match(sideband, base))
}

fn api_service_catalog_matches_provider(provider: &toml_edit::Table, base: &str) -> bool {
    provider
        .get("model_catalog_url")
        .and_then(|item| item.as_str())
        .is_some_and(|url| {
            crate::modules::codex_model_catalog_capabilities::matches_api_service_catalog_url(
                url, base,
            )
        })
}

pub(crate) fn remove_api_service_overrides_for_account_switch(
    profile_dir: &Path,
    doc: &mut Document,
) {
    use crate::modules::codex_model_catalog_capabilities as catalog;
    use crate::modules::codex_speed::{CLIENT_SERVICE_TIER_HEADER, CLIENT_SERVICE_TIER_VALUE};

    const RUNTIME_PROVIDER_ID: &str = "codex_local_access";

    if doc
        .get("preferred_auth_method")
        .and_then(|item| item.as_str())
        .is_some_and(|item| item.trim().eq_ignore_ascii_case("apikey"))
    {
        doc.remove("preferred_auth_method");
    }
    let owned_discovery = catalog::remove_managed_api_service_discovery(doc);
    let Some(provider) = doc
        .get("model_providers")
        .and_then(|providers| providers.get(RUNTIME_PROVIDER_ID))
        .and_then(|item| item.as_table())
    else {
        return;
    };
    let Some(base_url) = provider.get("base_url").and_then(|item| item.as_str()) else {
        return;
    };
    let is_local_provider = doc.get("model_provider").and_then(|item| item.as_str())
        == Some(RUNTIME_PROVIDER_ID);
    let was_managed = is_local_provider && is_loopback_realtime_sideband_url(base_url);
    let legacy_base = if !was_managed
        && is_local_provider
        && !is_loopback_realtime_sideband_url(base_url)
        && (owned_discovery
            || provider_header_value(provider, CLIENT_SERVICE_TIER_HEADER)
                .as_ref()
                .and_then(toml_edit::Value::as_str)
                == Some(CLIENT_SERVICE_TIER_VALUE))
    {
        recorded_takeover_realtime_base(profile_dir)
    } else {
        None
    };
    let previous_base = if was_managed {
        base_url
    } else if let Some(base) = legacy_base.as_deref() {
        base
    } else {
        return;
    };
    let remove_catalog = api_service_catalog_matches_provider(provider, previous_base);
    let remove_sideband = managed_realtime_sideband_matches(doc, previous_base);
    if remove_sideband {
        doc.remove("experimental_realtime_ws_base_url");
    }
    let provider = doc["model_providers"][RUNTIME_PROVIDER_ID]
        .as_table_mut()
        .expect("checked API Service provider table");
    if remove_catalog {
        provider.remove("model_catalog_url");
    }
    if was_managed || legacy_base.is_some() {
        provider.remove("supports_standalone_web_search");
    }
    if let Some(headers) = provider
        .get_mut("http_headers")
        .and_then(|item| item.as_table_like_mut())
    {
        let owned_keys: Vec<_> = headers
            .iter()
            .filter(|(key, item)| {
                key.eq_ignore_ascii_case(
                    crate::modules::codex_native_api::acp_local_history::PROFILE_HEADER,
                ) || (key.eq_ignore_ascii_case(CLIENT_SERVICE_TIER_HEADER)
                    && item.as_str() == Some(CLIENT_SERVICE_TIER_VALUE))
            })
            .map(|(key, _)| key.to_owned())
            .collect();
        let removed_header = !owned_keys.is_empty();
        for key in owned_keys {
            headers.remove(&key);
        }
        if removed_header && headers.is_empty() {
            provider.remove("http_headers");
        }
    }
}

pub(crate) fn reload_active_gateway_after_model_config_import(
    _instance_id: String,
    _revision: String,
) {
}

pub fn reload_provider_gateway_for_profile_in_background(
    _profile_dir: PathBuf,
    _account_id: String,
    _reason: &'static str,
) {
}

pub fn trigger_gateway_reload_in_background(_reason: &'static str) {}

pub async fn sync_grok_upstream_auth_files(_grok_account_id: String) -> Result<(), String> {
    Ok(())
}

pub fn sync_grok_upstream_auth_files_in_background(_grok_account_id: String) {}

pub async fn sync_running_api_service_speed(_speed: CodexAppSpeed) -> Result<(), String> {
    Ok(())
}

pub fn sync_sidecar_auth_file_for_account(account: &CodexAccount) -> Result<(), String> {
    if account.is_api_key_auth() {
        return Ok(());
    }
    // Fail closed when an existing legacy sidecar config file cannot be read or parsed,
    // so rotated credentials are preserved and surfaced instead of silently succeeding.
    let path = crate::modules::config::get_data_dir()?.join("codex_local_access.json");
    if !path.exists() {
        return Ok(());
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("读取旧版 codex_local_access.json 失败: {e}"))?;
    let _: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("解析旧版 codex_local_access.json 失败: {e}"))?;
    Ok(())
}

pub fn sync_sidecar_auth_file_for_account_with_current_task(
    _account: &CodexAccount,
) -> Result<(), String> {
    Ok(())
}

pub(crate) fn model_config_service_file_path() -> Result<PathBuf, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub(crate) fn model_config_service_sections(
    _collection: &CodexLocalAccessCollection,
) -> CodexModelConfigApiService {
    CodexModelConfigApiService::default()
}

pub(crate) fn apply_model_config_service_sections(
    _collection: &mut CodexLocalAccessCollection,
    _config: CodexModelConfigApiService,
) {
}

pub(crate) fn normalize_model_config_service_sections(
    config: CodexModelConfigApiService,
    _collection: &CodexLocalAccessCollection,
) -> CodexModelConfigApiService {
    config
}

pub(crate) async fn publish_model_config_service_import(
    _app: &AppHandle,
    _before: Option<CodexModelConfigApiService>,
    _after: Option<CodexLocalAccessCollection>,
) {
}

const CODEX_PROVIDER_MODEL_SHELL_POOL: &[&str] = &["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"];
const CODEX_PROVIDER_IDENTITY_ONLY_MODEL_IDS: &[&str] = &[
    "gpt-6.3-astra",
    crate::modules::codex_model_catalog::GPT_6_2_SOL_MODEL_ID,
    crate::modules::codex_model_catalog::GPT_6_2_ASTRA_MODEL_ID,
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6-astra",
    "gpt-6-sol",
    "gpt-6-luna",
    "gpt-5.5",
];
const LEGACY_DEEPSEEK_MODEL_IDS: &[(&str, &str)] = &[
    ("deepseek-flash", "gpt-5.6-luna"),
    ("deepseek-v4-flash", "gpt-5.6-luna"),
    ("deepseek-v4-pro", "gpt-5.6-sol"),
    ("deepseek-v4-flash-vision-exp", "gpt-5.6-terra"),
];

fn normalize_provider_gateway_models(models: Vec<&str>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut values = Vec::new();
    for model in models {
        let model = model.trim();
        if model.is_empty() || !seen.insert(model.to_ascii_lowercase()) {
            continue;
        }
        values.push(model.to_string());
    }
    values
}

fn is_provider_model_shell_slug(model: &str) -> bool {
    let model = model.trim();
    if model.is_empty() {
        return false;
    }
    CODEX_PROVIDER_MODEL_SHELL_POOL
        .iter()
        .any(|shell| shell.eq_ignore_ascii_case(model))
        || CODEX_PROVIDER_IDENTITY_ONLY_MODEL_IDS
            .iter()
            .any(|shell| shell.eq_ignore_ascii_case(model))
}

pub(crate) fn allocate_provider_model_slots(models: &[String]) -> Vec<ProviderGatewayModelSlot> {
    let upstream_models =
        normalize_provider_gateway_models(models.iter().map(String::as_str).collect());
    let mut used_shells = std::collections::HashSet::new();
    let mut slots = Vec::new();
    let mut deferred = Vec::new();

    for upstream_model in upstream_models {
        if is_provider_model_shell_slug(&upstream_model)
            && used_shells.insert(upstream_model.to_ascii_lowercase())
        {
            slots.push(ProviderGatewayModelSlot {
                client_model: upstream_model.clone(),
                upstream_model,
            });
        } else {
            deferred.push(upstream_model);
        }
    }

    let free_shells: Vec<&str> = CODEX_PROVIDER_MODEL_SHELL_POOL
        .iter()
        .copied()
        .filter(|shell| !used_shells.contains(&shell.to_ascii_lowercase()))
        .collect();
    let mut free_shells = free_shells.into_iter();

    for upstream_model in deferred {
        let shell = free_shells.next();
        let client_model = if upstream_model.to_ascii_lowercase().starts_with("deepseek") {
            upstream_model.clone()
        } else {
            shell.unwrap_or(&upstream_model).to_string()
        };
        slots.push(ProviderGatewayModelSlot {
            client_model,
            upstream_model,
        });
    }

    slots
}

pub(crate) fn raw_provider_model_slots(models: &[String]) -> Vec<ProviderGatewayModelSlot> {
    normalize_provider_gateway_models(models.iter().map(String::as_str).collect())
        .into_iter()
        .map(|model| ProviderGatewayModelSlot {
            client_model: model.clone(),
            upstream_model: model,
        })
        .collect()
}

pub(crate) fn is_codex_provider_shell_model_id(model: &str) -> bool {
    is_provider_model_shell_slug(model)
}

pub(crate) fn is_legacy_deepseek_model_id(model: &str) -> bool {
    LEGACY_DEEPSEEK_MODEL_IDS
        .iter()
        .any(|(_, legacy)| legacy.eq_ignore_ascii_case(model.trim()))
}

pub(crate) fn legacy_deepseek_model_id<'a>(
    model: &str,
    available: impl Iterator<Item = &'a str> + Clone,
) -> Option<&'a str> {
    LEGACY_DEEPSEEK_MODEL_IDS.iter().find_map(|(upstream, legacy)| {
        if !legacy.eq_ignore_ascii_case(model.trim()) {
            return None;
        }
        available
            .clone()
            .find(|candidate| candidate.eq_ignore_ascii_case(upstream))
    })
}

pub(crate) fn legacy_deepseek_model_aliases(
    _models: &[String],
) -> BTreeMap<&'static str, &'static str> {
    BTreeMap::new()
}

pub(crate) fn is_valid_gpt_reasoning_signature(_raw_signature: &str) -> bool {
    false
}

pub(crate) fn provider_gateway_wire_api_for_account(_account: &CodexAccount) -> &'static str {
    "responses"
}

pub fn estimate_known_model_token_cost_usd(
    _model: &str,
    _input_tokens: u64,
    _cached_input_tokens: u64,
    _output_tokens: u64,
) -> Option<f64> {
    None
}

pub(crate) fn is_image_generation_source_for_model(
    _account: &CodexAccount,
    _model: &str,
) -> bool {
    false
}

pub(crate) fn resolve_image_generation_source_model(
    _account: &CodexAccount,
    _collection: &CodexLocalAccessCollection,
    _explicit_model: Option<&str>,
) -> Option<String> {
    None
}

pub(crate) fn register_image_generation_source_models(
    _collection: &CodexLocalAccessCollection,
    _models: Vec<String>,
) -> Result<(), String> {
    Ok(())
}

pub(crate) fn configured_image_generation_settings() -> Result<CodexLocalAccessCollection, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub(crate) fn referenced_workbuddy_sources<'a>(
    _ids: impl IntoIterator<Item = &'a str>,
) -> Result<Vec<String>, String> {
    Ok(Vec::new())
}

pub(crate) async fn migrate_legacy_official_member(
    _id: &str,
    _source: &str,
) -> Result<(), String> {
    Ok(())
}

pub(crate) async fn chatgpt_plan_pool_snapshot(
) -> Result<(CodexLocalAccessGatewayMode, Vec<String>), String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub(crate) async fn chatgpt_plan_selected_bindings() -> Result<HashMap<String, String>, String> {
    Ok(HashMap::new())
}

pub(crate) async fn chatgpt_plan_state_snapshot() -> Result<CodexLocalAccessState, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub(crate) async fn pause_chatgpt_plan_service_endpoint(
    _id: &str,
) -> Result<CodexLocalAccessState, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub(crate) async fn pause_official_service_binding(
    _source: &str,
    _registration: &str,
) -> Result<(), String> {
    Ok(())
}

pub(crate) fn remember_chatgpt_plan_service_origin(_id: &str, _source: &str) -> Result<(), String> {
    Ok(())
}

pub(crate) async fn switch_chatgpt_plan_service_member_intent(
    _source_id: &str,
    _projection_id: Option<&str>,
    _official: bool,
    _binding_snapshot: Option<crate::modules::chatgpt_plan::SourceBindingSnapshot>,
    _association_snapshot: Option<crate::modules::chatgpt_plan::SourceAssociationSnapshot>,
    _require_existing: bool,
    _paused: bool,
) -> Result<CodexLocalAccessState, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub async fn acp_preview(
    _platform: AcpLaunchPlatform,
    _source_id: String,
    _instance_id: String,
) -> Result<AcpLaunchPreview, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub async fn save_acp_launch(
    _platform: AcpLaunchPlatform,
    _source_id: String,
    _instance_id: String,
    _settings: AcpLaunchSettings,
    _launch_cli: bool,
) -> Result<CodexAccount, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub async fn refresh_acp_models(
    _platform: AcpLaunchPlatform,
    _source_id: String,
) -> Result<Vec<AcpPoolModel>, String> {
    Ok(Vec::new())
}

pub(crate) async fn check_active_acp_runtimes() {}

pub(crate) fn injection_acp_member(_id: &str) -> Option<(AcpLaunchPlatform, &str)> {
    None
}

pub(crate) fn refresh_api_service_experimental_model_ids() {}

pub async fn update_local_access_capability_fallback(
    _config: CodexLocalAccessCapabilityFallbackConfig,
) -> Result<CodexLocalAccessState, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub async fn update_local_access_multi_agent(
    _config: CodexLocalAccessMultiAgentConfig,
) -> Result<CodexLocalAccessState, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}

pub fn validate_mixed_model_routing_config(
    _bind_account_id: Option<&str>,
    routing: &CodexInstanceModelRouting,
) -> Result<CodexInstanceModelRouting, String> {
    Ok(routing.clone())
}

pub fn register_model_provider_chat_test_run(_run_id: &str) {}

pub fn finish_model_provider_chat_test_run(_run_id: &str) {}

pub fn cancel_model_provider_chat_test_run(_run_id: &str) -> bool {
    false
}

pub fn is_model_provider_chat_test_cancelled(_run_id: &str) -> bool {
    false
}

pub async fn run_model_provider_gateway_chat_test(
    _req: CodexModelProviderGatewayChatTestRequest,
) -> Result<CodexModelProviderGatewayChatTestResult, String> {
    Err(SERVICE_ENABLE_REQUIRED.to_string())
}
