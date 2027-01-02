use super::{CodexAccount, ACCOUNT_CHECK_URL, resolve_account_check_target_account_id, parse_account_profile_from_check_response};
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, AUTHORIZATION};
use std::time::Duration;

#[derive(Debug)]
struct CodexAccountCheckError {
    message: String,
}

fn build_account_check_headers(account: &CodexAccount) -> Result<HeaderMap, CodexAccountCheckError> {
    let access_token = account.tokens.access_token.trim();
    if access_token.is_empty() {
        return Err(CodexAccountCheckError {
            message: "access_token 为空，无法执行官方账号检查".to_string(),
        });
    }

    let mut headers = HeaderMap::new();
    headers.insert(
        AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {}", access_token)).map_err(|error| {
            CodexAccountCheckError {
                message: format!("构建 Authorization 头失败: {}", error),
            }
        })?,
    );
    headers.insert(ACCEPT, HeaderValue::from_static("application/json"));

    if let Some(account_id) = resolve_account_check_target_account_id(account) {
        headers.insert(
            "ChatGPT-Account-Id",
            HeaderValue::from_str(&account_id).map_err(|error| CodexAccountCheckError {
                message: format!("构建 ChatGPT-Account-Id 头失败: {}", error),
            })?,
        );
    }

    Ok(headers)
}

async fn request_remote_account_check(
    account: &CodexAccount,
) -> Result<serde_json::Value, CodexAccountCheckError> {
    let headers = build_account_check_headers(account)?;

    let client = crate::modules::codex_proxy_runtime::client_builder(account, reqwest::Client::builder()
        .timeout(Duration::from_secs(10))).await.map_err(|_| CodexAccountCheckError {
            message: "PROXY_CLIENT_FAILED".into(),
        })?
        .build()
        .map_err(|error| CodexAccountCheckError {
            message: format!("创建官方账号检查客户端失败: {}", error),
        })?;

    let response = client
        .get(ACCOUNT_CHECK_URL)
        .headers(headers)
        .send()
        .await
        .map_err(|error| CodexAccountCheckError {
            message: format!("官方账号检查请求失败: {}", error),
        })?;
    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|error| CodexAccountCheckError {
            message: format!("读取官方账号检查响应失败: {}", error),
        })?;

    if !status.is_success() {
        return Err(CodexAccountCheckError {
            message: format!(
                "官方账号检查接口返回错误: status={}, body_len={}",
                status,
                body.len()
            ),
        });
    }

    serde_json::from_str(&body).map_err(|error| CodexAccountCheckError {
        message: format!("官方账号检查响应 JSON 解析失败: {}", error),
    })
}

pub(super) async fn fetch_remote_account_profile(
    account: &CodexAccount,
) -> Result<(Option<String>, Option<String>, Option<String>), String> {
    if account.is_api_key_auth() {
        return Err("API Key 账号不支持刷新远端资料".to_string());
    }

    let payload = request_remote_account_check(account)
        .await
        .map_err(|error| error.message)?;
    parse_account_profile_from_check_response(&payload, account)
}
