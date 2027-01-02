//! 只在实际使用 API Key 的配置目录启用原生 Fast，避免改动 OAuth 登录。
mod rspack_speed_assets;
#[cfg(test)]
mod predictions_preload;

use crate::modules::codex_account;
use serde_json::Value;
use std::path::Path;

fn nonempty(value: Option<&str>) -> Option<&str> {
    value.map(str::trim).filter(|value| !value.is_empty())
}

fn native_fast_eligible(doc: &toml_edit::Document, auth: &Value) -> bool {
    let selected = doc
        .get("profile")
        .and_then(|item| item.as_str())
        .and_then(|name| doc.get("profiles")?.get(name));
    let provider_id = selected
        .and_then(|profile| profile.get("model_provider"))
        .or_else(|| doc.get("model_provider"))
        .and_then(|item| item.as_str())
        .unwrap_or("openai");
    let provider = doc
        .get("model_providers")
        .and_then(|providers| providers.get(provider_id));
    let requires_auth = provider
        .and_then(|provider| provider.get("requires_openai_auth"))
        .and_then(|item| item.as_bool());
    let oauth = nonempty(auth.pointer("/tokens/id_token").and_then(Value::as_str)).is_some()
        && nonempty(auth.pointer("/tokens/access_token").and_then(Value::as_str)).is_some();
    let api_auth = nonempty(auth.get("OPENAI_API_KEY").and_then(Value::as_str));
    let bearer = provider
        .and_then(|provider| provider.get("experimental_bearer_token"))
        .and_then(|item| nonempty(item.as_str()));
    !oauth && (requires_auth == Some(false) || api_auth.is_some() || bearer.is_some())
}

fn read_profile(profile: &Path) -> Result<bool, ()> {
    let text = std::fs::read_to_string(profile.join("config.toml")).map_err(|_| ())?;
    let doc = crate::modules::codex_config_format::read_codex_config_doc_from_str(&text)
        .map_err(|_| ())?;
    // Respect file/keyring/auto selection on both macOS and Windows.
    let auth = codex_account::read_configured_codex_auth_value(profile)
        .map_err(|_| ())?
        .unwrap_or(Value::Null);
    Ok(native_fast_eligible(&doc, &auth))
}

fn native_fast_enabled_for_profile(profile: &Path) -> bool {
    read_profile(profile).unwrap_or(false)
}

pub(crate) fn prepare_native_fast_for_profile(base_dir: &Path, desktop: bool) -> Result<(), String> {
    if !native_fast_enabled_for_profile(base_dir) {
        return Ok(());
    }
    enable_native_fast_feature(base_dir)?;
    if desktop {
        // The profile worker shares this lookup. Never hold up launch on a cold ASAR scan.
        tauri::async_runtime::spawn_blocking(rspack_speed_assets::for_client);
    }
    Ok(())
}

fn enable_native_fast_feature(base_dir: &Path) -> Result<(), String> {
    let text = std::fs::read_to_string(base_dir.join("config.toml")).map_err(|e| e.to_string())?;
    let mut doc = crate::modules::codex_config_format::read_codex_config_doc_from_str(&text)
        .map_err(|e| e.to_string())?;
    if doc
        .get("features")
        .and_then(|v| v.get("fast_mode"))
        .and_then(|v| v.as_bool())
        == Some(true)
    {
        return Ok(());
    }
    if doc.get("features").is_none() {
        doc["features"] = toml_edit::table();
    }
    doc["features"]["fast_mode"] = toml_edit::value(true);
    let text = crate::modules::codex_config_format::codex_config_doc_to_string(&mut doc);
    crate::modules::codex_config_format::write_codex_config_toml_atomic(
        &base_dir.join("config.toml"),
        &text,
    )
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn oauth_takes_precedence_over_a_residual_api_key() {
        let doc = toml_edit::Document::new();
        assert!(!native_fast_eligible(&doc, &Value::Null));
        assert!(native_fast_eligible(&doc, &json!({"OPENAI_API_KEY": "test"})));
        assert!(!native_fast_eligible(&doc, &json!({
            "OPENAI_API_KEY": "test",
            "tokens": {"id_token": "id", "access_token": "access"}
        })));
    }

    #[test]
    fn selected_profile_sets_the_provider_policy() {
        let doc = r#"
            profile = "local"
            [profiles.local]
            model_provider = "custom"
            [model_providers.custom]
            requires_openai_auth = false
        "#.parse::<toml_edit::Document>().unwrap();
        assert!(native_fast_eligible(&doc, &Value::Null));
    }
}
