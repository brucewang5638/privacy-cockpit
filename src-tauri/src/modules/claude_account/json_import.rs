//! 按行导入账号。某行失败时，已落盘的成功行仍须返回给向导。
use super::{
    normalize_non_empty, prepare_api_key, prepare_desktop_gateway, save_account_and_index,
    upsert_account_from_snapshots, ClaudeAccount, ClaudeApiKeyProviderConfig,
    ClaudeDesktopGatewayModelMapping,
};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
#[cfg(test)]
use {
    super::{get_data_dir, load_account, load_index},
    serde_json::json,
    std::path::PathBuf,
};

// 凭据决定目标账号。仅覆盖备份明确携带的资料，校验完才把账号和索引一起保存。
fn save_provider_import(
    mut account: ClaudeAccount,
    value: &Value,
) -> Result<ClaudeAccount, String> {
    if let Some(tags) = value.get("tags") {
        let tags: Option<Vec<String>> = serde_json::from_value(tags.clone())
            .map_err(|_| "Claude 账号标签格式错误".to_string())?;
        account.tags = tags.map(|items| {
            items
                .into_iter()
                .filter_map(|tag| normalize_non_empty(Some(&tag)))
                .collect()
        });
    }
    if let Some(note) = value.get("account_note") {
        if !note.is_null() && !note.is_string() {
            return Err("Claude 账号备注格式错误".to_string());
        }
        account.account_note = normalize_non_empty(note.as_str());
    }
    save_account_and_index(account)
}

fn parse_import_item(value: &Value) -> Result<ClaudeAccount, String> {
    if is_desktop_oauth_json_import(value) {
        return Err(
            "Claude 普通登录态依赖本机 profile 快照，不支持 JSON 导入，请重新登录 Desktop 或改用 Claude Gateway。"
                .to_string(),
        );
    }

    if value
        .get("auth_mode")
        .or_else(|| value.get("authMode"))
        .and_then(|item| item.as_str())
        .map(|mode| {
            mode.eq_ignore_ascii_case("desktop_gateway")
                || mode.eq_ignore_ascii_case("desktopGateway")
        })
        .unwrap_or(false)
    {
        if let Some(api_key) = value
            .get("api_key")
            .or_else(|| value.get("apiKey"))
            .or_else(|| value.get("gatewayApiKey"))
            .and_then(|item| item.as_str())
        {
            let provider_value = value
                .get("apiProvider")
                .or_else(|| value.get("api_provider"))
                .or_else(|| {
                    value
                        .get("claude_credentials_raw")
                        .and_then(|item| item.get("apiProvider"))
                })
                .or_else(|| {
                    value
                        .get("claudeCredentialsRaw")
                        .and_then(|item| item.get("apiProvider"))
                });
            let account_name = value
                .get("email")
                .or_else(|| value.get("accountName"))
                .or_else(|| value.get("name"))
                .and_then(|item| item.as_str());
            let api_model_catalog = value
                .get("api_model_catalog")
                .or_else(|| value.get("apiModelCatalog"))
                .or_else(|| provider_value.and_then(|provider| provider.get("modelCatalog")))
                .and_then(|item| item.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(ToString::to_string))
                        .collect::<Vec<_>>()
                });
            let desktop_gateway_models = value
                .get("desktop_gateway_models")
                .or_else(|| value.get("desktopGatewayModels"))
                .or_else(|| value.get("inferenceModels"))
                .or_else(|| provider_value.and_then(|provider| provider.get("manualModels")))
                .and_then(|item| item.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| {
                            item.as_str().map(ToString::to_string).or_else(|| {
                                item.get("name")
                                    .or_else(|| item.get("id"))
                                    .and_then(|value| value.as_str())
                                    .map(ToString::to_string)
                            })
                        })
                        .collect::<Vec<_>>()
                });
            let api_extra_env = value
                .get("api_extra_env")
                .or_else(|| value.get("apiExtraEnv"))
                .or_else(|| provider_value.and_then(|provider| provider.get("extraEnv")))
                .and_then(|item| item.as_object())
                .map(|object| {
                    object
                        .iter()
                        .filter_map(|(key, value)| {
                            value.as_str().map(|value| (key.clone(), value.to_string()))
                        })
                        .collect::<BTreeMap<_, _>>()
                });
            let desktop_gateway_connection_mode = value
                .get("desktop_gateway_connection_mode")
                .or_else(|| value.get("desktopGatewayConnectionMode"))
                .or_else(|| value.get("gatewayConnectionMode"))
                .or_else(|| provider_value.and_then(|provider| provider.get("connectionMode")))
                .and_then(|item| item.as_str());
            let desktop_gateway_upstream_models = value
                .get("desktop_gateway_upstream_models")
                .or_else(|| value.get("desktopGatewayUpstreamModels"))
                .or_else(|| value.get("gatewayUpstreamModels"))
                .or_else(|| provider_value.and_then(|provider| provider.get("upstreamModels")))
                .and_then(|item| item.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(ToString::to_string))
                        .collect::<Vec<_>>()
                });
            let desktop_gateway_model_mappings = value
                .get("desktop_gateway_model_mappings")
                .or_else(|| value.get("desktopGatewayModelMappings"))
                .or_else(|| value.get("gatewayModelMappings"))
                .or_else(|| provider_value.and_then(|provider| provider.get("modelMappings")))
                .or_else(|| value.get("inferenceModels"))
                .and_then(|item| item.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| {
                            Some(ClaudeDesktopGatewayModelMapping {
                                desktop_model: item
                                    .get("desktop_model")
                                    .or_else(|| item.get("desktopModel"))
                                    .or_else(|| item.get("name"))
                                    .and_then(Value::as_str)?
                                    .to_string(),
                                upstream_model: item
                                    .get("upstream_model")
                                    .or_else(|| item.get("upstreamModel"))
                                    .or_else(|| item.get("target"))
                                    .or_else(|| item.get("name"))
                                    .or_else(|| item.get("id"))
                                    .and_then(Value::as_str)?
                                    .to_string(),
                                label_override: item
                                    .get("label_override")
                                    .or_else(|| item.get("labelOverride"))
                                    .and_then(Value::as_str)
                                    .and_then(|value| normalize_non_empty(Some(value))),
                                supports_1m: item
                                    .get("supports_1m")
                                    .or_else(|| item.get("supports1m"))
                                    .and_then(Value::as_bool)
                                    .filter(|value| *value),
                            })
                        })
                        .collect::<Vec<_>>()
                });
            let account = prepare_desktop_gateway(
                None,
                api_key,
                account_name,
                ClaudeApiKeyProviderConfig {
                    api_base_url: value
                        .get("api_base_url")
                        .or_else(|| value.get("apiBaseUrl"))
                        .or_else(|| value.get("inferenceGatewayBaseUrl"))
                        .or_else(|| provider_value.and_then(|provider| provider.get("baseUrl")))
                        .and_then(|item| item.as_str())
                        .map(ToString::to_string),
                    api_provider_id: value
                        .get("api_provider_id")
                        .or_else(|| value.get("apiProviderId"))
                        .or_else(|| provider_value.and_then(|provider| provider.get("id")))
                        .and_then(|item| item.as_str())
                        .map(ToString::to_string),
                    api_provider_name: value
                        .get("api_provider_name")
                        .or_else(|| value.get("apiProviderName"))
                        .or_else(|| provider_value.and_then(|provider| provider.get("name")))
                        .and_then(|item| item.as_str())
                        .map(ToString::to_string),
                    api_provider_source_tag: value
                        .get("api_provider_source_tag")
                        .or_else(|| value.get("apiProviderSourceTag"))
                        .or_else(|| provider_value.and_then(|provider| provider.get("sourceTag")))
                        .and_then(|item| item.as_str())
                        .map(ToString::to_string),
                    api_provider_website: value
                        .get("api_provider_website")
                        .or_else(|| value.get("apiProviderWebsite"))
                        .or_else(|| provider_value.and_then(|provider| provider.get("website")))
                        .and_then(|item| item.as_str())
                        .map(ToString::to_string),
                    api_provider_api_key_url: value
                        .get("api_provider_api_key_url")
                        .or_else(|| value.get("apiProviderApiKeyUrl"))
                        .or_else(|| provider_value.and_then(|provider| provider.get("apiKeyUrl")))
                        .and_then(|item| item.as_str())
                        .map(ToString::to_string),
                    api_key_field: None,
                    api_model_catalog,
                    api_extra_env,
                },
                value
                    .get("desktop_gateway_auth_scheme")
                    .or_else(|| value.get("desktopGatewayAuthScheme"))
                    .or_else(|| value.get("inferenceGatewayAuthScheme"))
                    .or_else(|| provider_value.and_then(|provider| provider.get("authScheme")))
                    .and_then(|item| item.as_str()),
                desktop_gateway_models,
                desktop_gateway_connection_mode,
                desktop_gateway_upstream_models,
                desktop_gateway_model_mappings,
            )?;
            return save_provider_import(account, value);
        }
    }

    if value
        .get("auth_mode")
        .or_else(|| value.get("authMode"))
        .and_then(|item| item.as_str())
        .map(|mode| mode.eq_ignore_ascii_case("api_key") || mode.eq_ignore_ascii_case("apikey"))
        .unwrap_or(false)
    {
        if let Some(api_key) = value
            .get("api_key")
            .or_else(|| value.get("apiKey"))
            .or_else(|| value.get("anthropicApiKey"))
            .and_then(|item| item.as_str())
        {
            let account_name = value
                .get("email")
                .or_else(|| value.get("accountName"))
                .or_else(|| value.get("name"))
                .and_then(|item| item.as_str());
            let provider_value = value
                .get("apiProvider")
                .or_else(|| value.get("api_provider"))
                .or_else(|| {
                    value
                        .get("claude_credentials_raw")
                        .and_then(|item| item.get("apiProvider"))
                });
            let api_model_catalog = value
                .get("api_model_catalog")
                .or_else(|| value.get("apiModelCatalog"))
                .or_else(|| provider_value.and_then(|provider| provider.get("modelCatalog")))
                .and_then(|item| item.as_array())
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item.as_str().map(ToString::to_string))
                        .collect::<Vec<_>>()
                });
            let api_extra_env = value
                .get("api_extra_env")
                .or_else(|| value.get("apiExtraEnv"))
                .or_else(|| provider_value.and_then(|provider| provider.get("extraEnv")))
                .and_then(|item| item.as_object())
                .map(|object| {
                    object
                        .iter()
                        .filter_map(|(key, value)| {
                            value.as_str().map(|value| (key.clone(), value.to_string()))
                        })
                        .collect::<BTreeMap<_, _>>()
                });
            let account = prepare_api_key(
                api_key,
                account_name,
                ClaudeApiKeyProviderConfig {
                    api_base_url: value
                        .get("api_base_url")
                        .or_else(|| value.get("apiBaseUrl"))
                        .or_else(|| provider_value.and_then(|provider| provider.get("baseUrl")))
                        .and_then(|item| item.as_str())
                        .map(ToString::to_string),
                    api_provider_id: value
                        .get("api_provider_id")
                        .or_else(|| value.get("apiProviderId"))
                        .or_else(|| provider_value.and_then(|provider| provider.get("id")))
                        .and_then(|item| item.as_str())
                        .map(ToString::to_string),
                    api_provider_name: value
                        .get("api_provider_name")
                        .or_else(|| value.get("apiProviderName"))
                        .or_else(|| provider_value.and_then(|provider| provider.get("name")))
                        .and_then(|item| item.as_str())
                        .map(ToString::to_string),
                    api_provider_source_tag: value
                        .get("api_provider_source_tag")
                        .or_else(|| value.get("apiProviderSourceTag"))
                        .or_else(|| provider_value.and_then(|provider| provider.get("sourceTag")))
                        .and_then(|item| item.as_str())
                        .map(ToString::to_string),
                    api_provider_website: value
                        .get("api_provider_website")
                        .or_else(|| value.get("apiProviderWebsite"))
                        .or_else(|| provider_value.and_then(|provider| provider.get("website")))
                        .and_then(|item| item.as_str())
                        .map(ToString::to_string),
                    api_provider_api_key_url: value
                        .get("api_provider_api_key_url")
                        .or_else(|| value.get("apiProviderApiKeyUrl"))
                        .or_else(|| provider_value.and_then(|provider| provider.get("apiKeyUrl")))
                        .and_then(|item| item.as_str())
                        .map(ToString::to_string),
                    api_key_field: value
                        .get("api_key_field")
                        .or_else(|| value.get("apiKeyField"))
                        .or_else(|| provider_value.and_then(|provider| provider.get("keyField")))
                        .and_then(|item| item.as_str())
                        .map(ToString::to_string),
                    api_model_catalog,
                    api_extra_env,
                },
            )?;
            return save_provider_import(account, value);
        }
    }

    if let Some(id) = value.get("id").and_then(|item| item.as_str()) {
        if value.get("claude_credentials_raw").is_some()
            || value.get("claudeCredentialsRaw").is_some()
        {
            let mut account: ClaudeAccount = serde_json::from_value(value.clone())
                .map_err(|e| format!("解析 Claude 账号失败: {}", e))?;
            if account.id.trim().is_empty() {
                account.id = id.to_string();
            }
            return save_account_and_index(account);
        }
    }

    let credentials_raw = value
        .get("claude_credentials_raw")
        .or_else(|| value.get("claudeCredentialsRaw"))
        .or_else(|| value.get("credentials"))
        .cloned()
        .unwrap_or_else(|| {
            if value.get("claudeAiOauth").is_some() {
                value.clone()
            } else {
                Value::Null
            }
        });
    let config_raw = value
        .get("claude_config_raw")
        .or_else(|| value.get("claudeConfigRaw"))
        .or_else(|| value.get("config"))
        .cloned()
        .unwrap_or_else(|| {
            if value.get("oauthAccount").is_some() {
                value.clone()
            } else {
                Value::Null
            }
        });
    upsert_account_from_snapshots(credentials_raw, config_raw)
}

fn is_desktop_oauth_mode_value(mode: &str) -> bool {
    mode.eq_ignore_ascii_case("desktop_oauth")
        || mode.eq_ignore_ascii_case("desktop_o_auth")
        || mode.eq_ignore_ascii_case("desktopOAuth")
}

fn is_desktop_oauth_json_import(value: &Value) -> bool {
    if value
        .get("auth_mode")
        .or_else(|| value.get("authMode"))
        .and_then(|item| item.as_str())
        .map(is_desktop_oauth_mode_value)
        .unwrap_or(false)
    {
        return true;
    }

    if value.get("desktop_profile_dir").is_some()
        || value.get("desktopProfileDir").is_some()
        || value.get("desktop_profile_imported_at").is_some()
        || value.get("desktopProfileImportedAt").is_some()
    {
        return true;
    }

    if value
        .get("claude_credentials_raw")
        .or_else(|| value.get("claudeCredentialsRaw"))
        .and_then(|item| item.get("authMode"))
        .and_then(|item| item.as_str())
        .map(is_desktop_oauth_mode_value)
        .unwrap_or(false)
    {
        return true;
    }

    value
        .get("claude_config_raw")
        .or_else(|| value.get("claudeConfigRaw"))
        .and_then(|item| item.get("desktopProfile"))
        .is_some()
}

#[derive(Serialize)]
pub struct ClaudeJsonImportResult {
    pub imported: Vec<ClaudeAccount>,
    pub failed: Vec<ClaudeJsonImportFailure>,
}

#[derive(Serialize)]
pub struct ClaudeJsonImportFailure {
    pub index: usize,
    pub error: String,
}

pub fn import_from_json(json_content: &str) -> Result<ClaudeJsonImportResult, String> {
    let value: Value =
        serde_json::from_str(json_content).map_err(|e| format!("解析 JSON 失败: {}", e))?;
    let items = value
        .as_array()
        .or_else(|| value.get("accounts").and_then(Value::as_array))
        .map(Vec::as_slice)
        .unwrap_or_else(|| std::slice::from_ref(&value));
    let mut imported = Vec::new();
    let mut failed = Vec::new();
    // Each successful row is already committed by parse_import_item.
    for (index, item) in items.iter().enumerate() {
        match parse_import_item(item) {
            Ok(account) => imported.push(account),
            Err(error) => failed.push(ClaudeJsonImportFailure { index, error }),
        }
    }
    Ok(ClaudeJsonImportResult { imported, failed })
}

#[cfg(test)]
#[test]
fn claude_json_import_keeps_saved_rows_and_continues_after_a_bad_key() {
    const CHILD: &str = "COCKPIT_TEST_CLAUDE_JSON_IMPORT_DIR";
    let Some(root) = std::env::var_os(CHILD) else {
        let root = tempfile::tempdir().unwrap();
        let mut child = std::process::Command::new(std::env::current_exe().unwrap());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            child.creation_flags(0x08000000);
        }
        let output = child
            .arg("claude_json_import_keeps_saved_rows_and_continues_after_a_bad_key")
            .env(CHILD, root.path())
            .env("COCKPIT_TOOLS_TEST_DATA_DIR", root.path())
            .env("COCKPIT_TOOLS_DATA_DIR", root.path())
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("1 passed"),
            "{stdout}\n{}",
            String::from_utf8_lossy(&output.stderr)
        );
        return;
    };
    assert_eq!(get_data_dir().unwrap(), PathBuf::from(root));
    let rows = json!([
        {"auth_mode": "api_key", "api_key": "sk-ant-fixture-a"},
        {"auth_mode": "api_key", "api_key": ""},
        {"auth_mode": "api_key", "api_key": "sk-ant-fixture-b"}
    ]);
    for payload in [rows.clone(), json!({"accounts": rows})] {
        let result = import_from_json(&payload.to_string()).unwrap();
        assert_eq!(result.failed.len(), 1);
        assert_eq!(result.failed[0].index, 1);
        assert!(result.failed[0].error.contains("API Key"));
        assert_eq!(result.imported.len(), 2);
        let index = load_index().unwrap();
        assert_eq!(index.accounts.len(), 2);
        for account in result.imported {
            assert!(index.accounts.iter().any(|item| item.id == account.id));
            assert_eq!(load_account(&account.id).unwrap().api_key, account.api_key);
        }
    }
    for mode in ["api_key", "desktop_gateway"] {
        let input = json!({
            "auth_mode": mode, "api_key": "sk-ant-test-only-labels",
            "api_base_url": "https://example.invalid", "email": "fixture",
            "desktop_gateway_models": ["claude-sonnet-4-6"]
        });
        let mut backup = input.clone();
        backup["tags"] = json!(["测试", "工作"]);
        backup["account_note"] = json!("环境一");
        let saved = parse_import_item(&backup).unwrap();
        let reread = load_account(&saved.id).unwrap();
        assert_eq!(reread.tags, Some(vec!["测试".into(), "工作".into()]));
        assert_eq!(reread.account_note.as_deref(), Some("环境一"));
        let again = parse_import_item(&input).unwrap();
        assert_eq!(again.tags, reread.tags);
        assert_eq!(again.account_note, reread.account_note);
        backup["tags"] = json!([false]);
        backup["email"] = json!("invalid");
        assert!(parse_import_item(&backup).is_err());
        assert_eq!(load_account(&saved.id).unwrap().email, saved.email);
        backup["tags"] = json!([]);
        backup["account_note"] = json!("");
        let cleared = parse_import_item(&backup).unwrap();
        assert_eq!(cleared.tags, Some(vec![]));
        assert!(cleared.account_note.is_none());
    }
    let rejected = import_from_json(r#"{"auth_mode":"desktop_oauth"}"#).unwrap();
    assert!(rejected.imported.is_empty());
    assert_eq!(rejected.failed.len(), 1);
    assert!(import_from_json("not JSON").is_err());
}
