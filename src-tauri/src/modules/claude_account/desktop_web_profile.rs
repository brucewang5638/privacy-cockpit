//! 解释 Web 资料响应并合并账号字段。网络失败不能当作登录失效。
use super::desktop_plan::{
    desktop_plan_from_profile, desktop_plan_organization, find_string_by_key,
    first_string_path_candidates, is_desktop_plan_placeholder,
};
use super::desktop_usage::desktop_web_usage_to_quota;
use super::profile_storage::slim_web_profile_for_storage;
use super::{
    desktop_error_is_cloudflare_challenge, normalize_non_empty, now_ts, now_ts_ms,
    read_string_path, ClaudeAccount, ClaudeQuotaErrorInfo,
};
use crate::modules::logger;
use serde_json::{json, Value};

fn desktop_web_profile_summary(profile: &Value) -> Value {
    let email = first_string_path_candidates(
        Some(profile),
        &[
            &["endpoints", "accountProfile", "account", "email"],
            &["endpoints", "accountProfile", "account", "email_address"],
            &["endpoints", "accountProfile", "email"],
            &["endpoints", "account", "account", "email"],
            &["endpoints", "account", "email"],
            &["endpoints", "bootstrapAppStart", "account", "email"],
            &["endpoints", "bootstrapAppStart", "user", "email"],
        ],
    )
    .or_else(|| find_string_by_key(profile, &["email", "email_address", "emailAddress"]));
    let avatar_url = first_string_path_candidates(
        Some(profile),
        &[
            &["endpoints", "accountProfile", "account", "avatar_url"],
            &["endpoints", "accountProfile", "account", "avatarUrl"],
            &["endpoints", "accountProfile", "account", "picture"],
            &["endpoints", "account", "avatar_url"],
            &["endpoints", "account", "picture"],
            &["endpoints", "bootstrapAppStart", "account", "avatar_url"],
        ],
    )
    .or_else(|| {
        find_string_by_key(
            profile,
            &[
                "avatar_url",
                "avatarUrl",
                "profile_image_url",
                "profileImageUrl",
                "picture",
                "picture_url",
                "image_url",
            ],
        )
    });
    let account_uuid = first_string_path_candidates(
        Some(profile),
        &[
            &["endpoints", "accountProfile", "account", "uuid"],
            &["endpoints", "account", "uuid"],
            &["endpoints", "account", "account", "uuid"],
            &["endpoints", "bootstrapAppStart", "account", "uuid"],
        ],
    )
    .or_else(|| find_string_by_key(profile, &["account_uuid", "accountUuid"]));
    let organization = desktop_plan_organization(profile);
    let organization_uuid = read_string_path(profile, &["lastActiveOrg"])
        .or_else(|| organization.and_then(|org| read_string_path(org, &["uuid"])));
    let organization_name = organization.and_then(|org| read_string_path(org, &["name"]));
    let (plan_type, raw_plan) = desktop_plan_from_profile(profile);
    json!({
        "fetchedAt": read_string_path(profile, &["fetchedAt"]),
        "email": email,
        "avatarUrl": avatar_url,
        "accountUuid": account_uuid,
        "organizationUuid": organization_uuid,
        "organizationName": organization_name,
        "planType": plan_type,
        "rawPlan": raw_plan,
        "errors": profile.get("errors").cloned(),
    })
}

fn shorten_profile_error(raw: &str) -> String {
    let trimmed = raw.trim();
    let mut value = String::new();
    for ch in trimmed.chars().take(180) {
        value.push(ch);
    }
    if trimmed.chars().count() > 180 {
        value.push_str("...");
    }
    value
}

pub(super) fn desktop_web_profile_error_message(profile: &Value) -> Option<String> {
    let errors = profile.get("errors")?.as_object()?;
    let first_error = errors
        .values()
        .filter_map(|value| normalize_non_empty(value.as_str()))
        .next()?;
    if desktop_error_is_cloudflare_challenge(&first_error) {
        return Some(
            "Claude Web 接口被 Cloudflare 校验拦截，暂时无法读取账号资料、订阅或额度；切号不受影响。"
                .to_string(),
        );
    }
    Some(format!(
        "Claude Web 资料接口失败: {}",
        shorten_profile_error(&first_error)
    ))
}

/// Reported when Claude Web no longer accepts the saved login.
const DESKTOP_SESSION_INVALID_CODE: &str = "desktop_session_invalid";
pub(super) const DESKTOP_USAGE_FAILED_CODE: &str = "desktop_usage_refresh_failed";

fn desktop_usage_error_is_session_invalid(error: &str) -> bool {
    error.contains("account_session_invalid")
}

pub(super) fn desktop_web_usage_error_code(profile: &Value) -> &'static str {
    let session_invalid = profile
        .pointer("/errors/organizationUsage")
        .and_then(Value::as_str)
        .is_some_and(desktop_usage_error_is_session_invalid);
    if session_invalid {
        DESKTOP_SESSION_INVALID_CODE
    } else {
        DESKTOP_USAGE_FAILED_CODE
    }
}

/// A network or Cloudflare failure says nothing about the login, so it must not
/// clear an earlier rejection. A successful refresh or a new login does.
pub(super) fn set_desktop_usage_error(account: &mut ClaudeAccount, code: &str, message: String) {
    let already_invalid = account
        .quota_error
        .as_ref()
        .is_some_and(|error| error.code.as_deref() == Some(DESKTOP_SESSION_INVALID_CODE));
    if already_invalid && code != DESKTOP_SESSION_INVALID_CODE {
        return;
    }
    account.quota_error = Some(ClaudeQuotaErrorInfo {
        code: Some(code.to_string()),
        message,
        timestamp: now_ts(),
    });
}

pub(super) fn desktop_web_usage_error_message(profile: &Value) -> Option<String> {
    let error = profile
        .get("errors")
        .and_then(|value| value.as_object())
        .and_then(|errors| errors.get("organizationUsage"))
        .and_then(|value| normalize_non_empty(value.as_str()))?;
    if error.contains("missing lastActiveOrg") {
        return Some("Claude 账号缺少组织信息，暂时无法刷新额度。".to_string());
    }
    if desktop_usage_error_is_session_invalid(&error) {
        return Some("Claude 登录已失效，请重新登录；如果无法登录，账号可能已被停用。".to_string());
    }
    if desktop_error_is_cloudflare_challenge(&error) {
        return Some(
            "Claude Web usage 接口被 Cloudflare 校验拦截，暂时无法刷新额度；已保留旧缓存。"
                .to_string(),
        );
    }
    Some(format!(
        "Claude 额度刷新失败: {}",
        shorten_profile_error(&error)
    ))
}

pub(super) fn desktop_account_has_real_profile_data(account: &ClaudeAccount) -> bool {
    account
        .email
        .split_once('@')
        .map(|(_, domain)| domain.contains('.'))
        .unwrap_or(false)
        || account.account_uuid.is_some()
        || account.avatar_url.is_some()
        || account
            .plan_type
            .as_deref()
            .and_then(|value| normalize_non_empty(Some(value)))
            .map(|value| !value.eq_ignore_ascii_case("Claude"))
            .unwrap_or(false)
        || account
            .organization_name
            .as_deref()
            .and_then(|value| normalize_non_empty(Some(value)))
            .map(|value| !value.eq_ignore_ascii_case("Claude"))
            .unwrap_or(false)
}

pub(super) fn apply_desktop_web_profile(account: &mut ClaudeAccount, profile: &Value) -> bool {
    let summary = desktop_web_profile_summary(profile);
    let mut applied = false;
    let quota = desktop_web_usage_to_quota(profile);
    if let Some(quota) = quota {
        account.quota = Some(quota);
        // 仅存瘦身后的 webProfile，避免 bootstrapAppStart 中的 statsig / feature flags
        // / system_prompts 等数 MB 包体颍到账号文件与导出 JSON。
        account.claude_usage_raw = Some(slim_web_profile_for_storage(profile));
        let now_ms = now_ts_ms();
        account.usage_updated_at = Some(now_ms);
        account.usage_last_attempt_at = Some(now_ms);
        applied = true;
    } else {
        // 额度未识别时输出诊断信息，便于定位是接口失败还是字段结构不识别。
        let usage_node = profile
            .get("endpoints")
            .and_then(|v| v.get("organizationUsage"));
        let usage_keys: Vec<String> = usage_node
            .and_then(|v| v.as_object())
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        let usage_err = profile
            .get("errors")
            .and_then(|v| v.get("organizationUsage"))
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        logger::log_warn(&format!(
            "[Claude] organizationUsage 未识别: account_id={}, usage_present={}, usage_keys={:?}, usage_error={:?}",
            account.id,
            usage_node.is_some(),
            usage_keys,
            usage_err
        ));
    }
    if let Some(email) = read_string_path(&summary, &["email"]) {
        account.email = email;
        applied = true;
    }
    if let Some(account_uuid) = read_string_path(&summary, &["accountUuid"]) {
        account.account_uuid = Some(account_uuid);
        applied = true;
    }
    if let Some(organization_uuid) = read_string_path(&summary, &["organizationUuid"]) {
        account.organization_uuid = Some(organization_uuid);
        applied = true;
    }
    if let Some(organization_name) = read_string_path(&summary, &["organizationName"]) {
        account.organization_name = Some(organization_name);
        applied = true;
    }
    if let Some(plan_type) = read_string_path(&summary, &["planType"]) {
        account.plan_type = Some(plan_type);
        applied = true;
    } else if account
        .plan_type
        .as_deref()
        .map(is_desktop_plan_placeholder)
        .unwrap_or(false)
    {
        account.plan_type = None;
        applied = true;
    }
    if let Some(avatar_url) = read_string_path(&summary, &["avatarUrl"]) {
        account.avatar_url = Some(avatar_url);
        applied = true;
    }
    if applied {
        account.profile_updated_at = Some(now_ts_ms());
    } else if !desktop_account_has_real_profile_data(account) {
        account.profile_updated_at = None;
    }
    if let Some(config) = account.claude_config_raw.as_mut() {
        if !config.is_object() {
            *config = json!({});
        }
        if let Some(object) = config.as_object_mut() {
            let desktop_profile = object
                .entry("desktopProfile".to_string())
                .or_insert_with(|| json!({}));
            if !desktop_profile.is_object() {
                *desktop_profile = json!({});
            }
            if let Some(desktop_object) = desktop_profile.as_object_mut() {
                desktop_object.insert("webProfileSummary".to_string(), summary);
            }
        }
    }
    applied
}

#[cfg(test)]
mod desktop_session_status_tests {
    use super::*;

    fn failed_usage(error: &str) -> Value {
        json!({ "errors": { "organizationUsage": error } })
    }

    fn account() -> ClaudeAccount {
        serde_json::from_value(json!({
            "id": "claude_desktop_test",
            "email": "user@example.com",
            "auth_mode": "desktop_oauth",
            "created_at": 0,
            "last_used": 0
        }))
        .unwrap()
    }

    fn code(account: &ClaudeAccount) -> Option<&str> {
        account.quota_error.as_ref()?.code.as_deref()
    }

    #[test]
    fn only_a_rejected_login_is_reported_as_invalid() {
        let rejected = failed_usage(
            r#"HTTP 403 {"type":"error","error":{"type":"permission_error","message":"Invalid authorization","details":{"error_code":"account_session_invalid"}}}"#,
        );
        assert_eq!(
            desktop_web_usage_error_code(&rejected),
            DESKTOP_SESSION_INVALID_CODE
        );
        assert!(desktop_web_usage_error_message(&rejected)
            .unwrap()
            .contains("登录已失效"));

        for error in [
            "请求失败: error sending request",
            "HTTP 403 <title>Just a moment...</title>",
            r#"HTTP 403 {"error":{"type":"permission_error","message":"Forbidden"}}"#,
        ] {
            assert_eq!(
                desktop_web_usage_error_code(&failed_usage(error)),
                DESKTOP_USAGE_FAILED_CODE
            );
        }
    }

    #[test]
    fn an_unrelated_failure_does_not_clear_a_rejected_login() {
        let mut account = account();
        set_desktop_usage_error(&mut account, DESKTOP_USAGE_FAILED_CODE, "offline".into());
        assert_eq!(code(&account), Some(DESKTOP_USAGE_FAILED_CODE));
        set_desktop_usage_error(
            &mut account,
            DESKTOP_SESSION_INVALID_CODE,
            "rejected".into(),
        );
        assert_eq!(code(&account), Some(DESKTOP_SESSION_INVALID_CODE));
        set_desktop_usage_error(&mut account, DESKTOP_USAGE_FAILED_CODE, "offline".into());
        assert_eq!(code(&account), Some(DESKTOP_SESSION_INVALID_CODE));
    }

    #[test]
    fn failed_attempt_preserves_usage_updated_at_and_cached_quota() {
        let mut acc = account();
        let initial_success_ms = 1_700_000_000_000;
        let attempt_ms = 1_700_000_060_000;
        acc.usage_updated_at = Some(initial_success_ms);
        acc.usage_last_attempt_at = Some(initial_success_ms);
        acc.quota = Some(crate::models::claude::ClaudeQuota {
            five_hour_percentage: 25,
            five_hour_reset_time: None,
            seven_day_percentage: 40,
            seven_day_reset_time: None,
            seven_day_sonnet_percentage: None,
            seven_day_sonnet_reset_time: None,
            extra_usage_percentage: None,
            extra_usage_reset_time: None,
            extra_usage_used_cents: None,
            extra_usage_limit_cents: None,
            raw_data: None,
        });

        acc.usage_last_attempt_at = Some(attempt_ms);
        set_desktop_usage_error(&mut acc, DESKTOP_USAGE_FAILED_CODE, "network down".into());
        assert_eq!(acc.usage_updated_at, Some(initial_success_ms));
        assert_eq!(acc.usage_last_attempt_at, Some(attempt_ms));
        assert!(acc.quota.is_some());

        let json = serde_json::to_value(&acc).expect("serialize");
        assert_eq!(json["usage_updated_at"], initial_success_ms);
        assert_eq!(json["usage_last_attempt_at"], attempt_ms);
    }
}
