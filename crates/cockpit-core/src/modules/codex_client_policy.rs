//! Client projection rules shared by the desktop and standalone CLI.
use crate::models::codex::CodexAccount;

pub const CHATGPT_PLAN_PROVIDER_ID: &str = "cockpit_chatgpt_plan";

pub fn is_chatgpt_plan_account(account: &CodexAccount) -> bool {
    account.api_provider_id.as_deref() == Some(CHATGPT_PLAN_PROVIDER_ID)
}

/// Identifies the profile without exposing a local path in an automation reply.
pub fn profile_key(dir: &std::path::Path) -> String {
    use sha2::{Digest, Sha256};
    let path = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_owned());
    format!("{:x}", Sha256::digest(path.as_os_str().as_encoded_bytes()))
}

pub(crate) fn validate_switch(account: &CodexAccount) -> Result<(), String> {
    let Some(key) = switch_error_key(
        account.api_provider_id.as_deref(),
        account.is_agent_identity_auth(),
        &account.token_source_mode,
    )? else {
        return Ok(());
    };
    Err(super::i18n::translate(
        &super::config::get_user_config().language,
        key,
        &[],
    ))
}

/// 宿主负责读取语言设置，核心库只决定切换限制和对应的翻译键。
pub fn switch_error_key(
    provider: Option<&str>,
    agent_identity: bool,
    token_source: &str,
) -> Result<Option<&'static str>, String> {
    let key = if provider == Some(CHATGPT_PLAN_PROVIDER_ID) {
        return Err("CHATGPT_PLAN_API_SERVICE_ONLY".into());
    } else if agent_identity {
        "codex.agentIdentityRegistration.apiOnlyActionError"
    } else if token_source.trim() == "chatgpt_web_session" {
        "codex.webSessionImport.actionBlocked"
    } else {
        return Ok(None);
    };
    Ok(Some(key))
}

pub(crate) fn provider_gateway_wire_api_for_account(account: &CodexAccount) -> String {
    if account.auth_mode != crate::models::codex::CodexAuthMode::Apikey {
        return "responses".to_string();
    }
    if let Some(wire_api) = account
        .api_wire_api
        .as_deref()
        .map(|value| value.trim().to_ascii_lowercase())
        .filter(|value| {
            matches!(
                value.as_str(),
                "responses" | "chat_completions" | "anthropic"
            )
        })
    {
        return wire_api;
    }
    let base_url = account
        .api_base_url
        .as_deref()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    if base_url.contains("/chat/completions") {
        return "chat_completions".to_string();
    }
    let host = url::Url::parse(&base_url)
        .ok()
        .and_then(|url| url.host_str().map(|host| host.to_ascii_lowercase()))
        .unwrap_or_default();
    let chat_hosts = [
        "api.deepseek.com",
        "api.moonshot.cn",
        "api.siliconflow.cn",
        "api.siliconflow.com",
        "open.bigmodel.cn",
        "api.z.ai",
        "volces.com",
        "bytepluses.com",
        "qianfan.baidubce.com",
        "dashscope.aliyuncs.com",
        "api.stepfun.com",
        "api.stepfun.ai",
        "modelscope.cn",
        "api.longcat.chat",
        "api.mini-max.chat",
        "api.tbox.cn",
        "api.mimo.dev",
        "api.xiaomimimo.com",
        "token-plan-cn.xiaomimimo.com",
        "api.novita.ai",
        "integrate.api.nvidia.com",
        "runapi.co",
        "www.relaxycode.com",
        "cp.compshare.cn",
        "api.lemondata.cc",
        "e-flowcode.cc",
        "cc-api.pipellm.ai",
        "openrouter.ai",
        "api.therouter.ai",
    ];
    if chat_hosts.iter().any(|pattern| host.contains(pattern)) {
        "chat_completions".to_string()
    } else {
        "responses".to_string()
    }
}
/// Only align an existing constraint. Absence means the client chooses by login.
pub fn align_login_method(doc: &mut toml_edit::Document, target: &str) -> bool {
    let Some(current) = doc.get("forced_login_method").and_then(|v| v.as_str()) else {
        return false;
    };
    if current.trim().eq_ignore_ascii_case(target) {
        return false;
    }
    doc["forced_login_method"] = toml_edit::value(target);
    true
}

/// Native login representation shared by the desktop and standalone CLI.
pub(crate) fn oauth_auth_value(account: &CodexAccount) -> Result<serde_json::Value, String> {
    oauth_auth_from_tokens(&account.tokens, account.account_id.as_deref(), account.token_updated_at)
}

/// 只投影客户端需要的令牌，不让完整桌面账号（含代理、路由等）跨越边界。
pub fn oauth_auth_from_tokens(
    tokens: &crate::models::codex::CodexTokens,
    account_id: Option<&str>,
    updated_at: Option<i64>,
) -> Result<serde_json::Value, String> {
    use crate::models::codex::{CodexAuthFile, CodexAuthTokens};
    use crate::modules::codex_account::extract_chatgpt_account_id_from_access_token;
    let normalize_optional_ref = |value: Option<&str>| {
        value
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_owned)
    };
    if tokens.access_token.trim().is_empty() {
        return Err("OAuth 账号缺少 access_token，无法写入 auth.json".to_string());
    }

    // Access-token-only accounts: prefer official personal_access_token shape
    // (no empty id_token / fabricated refresh) when neither id nor refresh exist.
    if tokens.id_token.trim().is_empty()
        && normalize_optional_ref(tokens.refresh_token.as_deref()).is_none()
    {
        // 官方 personal access token 形态：只写凭据字段，不写 auth_mode（兼容旧版 Codex 反序列化）。
        return Ok(serde_json::json!({
            "OPENAI_API_KEY": null,
            "personal_access_token": tokens.access_token,
        }));
    }

    // Both targets store whole seconds in UTC. Match the desktop JSON shape without a fractional suffix.
    let last_refresh = updated_at
        .and_then(|timestamp| chrono::DateTime::<chrono::Utc>::from_timestamp(timestamp, 0))
        .map(|value| {
            serde_json::Value::String(value.to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
        });
    let value = serde_json::to_value(CodexAuthFile {
        auth_mode: Some("chatgpt".to_string()),
        openai_api_key: Some(serde_json::Value::Null),
        base_url: None,
        tokens: Some(CodexAuthTokens {
            oauth_provenance: None,
            login_owner_id: None,
            id_token: tokens.id_token.clone(),
            access_token: tokens.access_token.clone(),
            // Codex CLI's auth.json parser requires the refresh_token key to
            // exist even for access-token-only accounts. Use an empty string so
            // Cockpit can switch short-lived opaque `at-...` credentials without
            // inventing a refresh token that would be sent to OAuth refresh.
            refresh_token: Some(
                normalize_optional_ref(tokens.refresh_token.as_deref()).unwrap_or_default(),
            ),
            // Missing id_token metadata must not discard an available workspace identity.
            // Preserve an explicit stored identity; otherwise use the access-token claim.
            account_id: normalize_optional_ref(account_id).or_else(|| {
                extract_chatgpt_account_id_from_access_token(&tokens.access_token)
            }),
        }),
        agent_identity: None,
        personal_access_token: None,
        last_refresh,
    })
    .map_err(|e| format!("auth.json 序列化失败: {}", e))?;
    Ok(value)
}
