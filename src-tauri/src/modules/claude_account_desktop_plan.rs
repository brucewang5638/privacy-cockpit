//! 资料字段与套餐识别。先确定当前组织，再判断套餐，避免混用多个组织的权益。
use super::{normalize_non_empty, read_string_path, ClaudeAccount, ClaudeAuthMode};
use serde_json::{json, Value};

pub(super) fn first_string_path_candidates(
    value: Option<&Value>,
    paths: &[&[&str]],
) -> Option<String> {
    let value = value?;
    paths.iter().find_map(|path| read_string_path(value, path))
}

pub(super) fn find_string_by_key(value: &Value, keys: &[&str]) -> Option<String> {
    match value {
        Value::Object(object) => {
            for key in keys {
                if let Some(found) = object
                    .get(*key)
                    .and_then(|item| normalize_non_empty(item.as_str()))
                {
                    return Some(found);
                }
            }
            object
                .values()
                .find_map(|item| find_string_by_key(item, keys))
        }
        Value::Array(items) => items.iter().find_map(|item| find_string_by_key(item, keys)),
        _ => None,
    }
}

/// 对齐官方 Claude.app `fai` 函数的 4 个枚举。
/// 只识别：free / claude_pro / claude_max / raven（raven 进一步看 isEnterprise 拆为 Team / Enterprise）。
/// 其他一律返回 None，与官方 “拿不到 paidAccountTier 则不显示” 一致。
/// 额外兼容本地 profile 中用于细分 Max 档位的 rate limit tier。
pub(super) fn normalize_desktop_plan_value(value: Option<String>) -> Option<String> {
    let value = value.and_then(|item| normalize_non_empty(Some(item.as_str())))?;
    let key = value
        .trim()
        .to_ascii_lowercase()
        .replace('-', " ")
        .replace('_', " ");
    let normalized = match key.as_str() {
        "default claude max 20x" | "claude max 20x" | "max 20x" => "Max 20x",
        "default claude max 5x" | "claude max 5x" | "max 5x" => "Max 5x",
        "claude max" | "max" => "Max",
        "claude pro" | "pro" => "Pro",
        "default claude ai" | "free" | "claude free" => "Free",
        // OAuth profile organization_type 路径：claude_enterprise / claude_team
        "claude enterprise" | "enterprise" => "Enterprise",
        "claude team" | "team" => "Team",
        // 其它取值（claude_desktop、desktop、personal、individual、apple_subscription 等）一律不识别。
        _ => return None,
    };
    Some(normalized.to_string())
}

/// 从 capabilities 数组中提取小写字符串（对齐 ["chat", "claude_pro"] 这种结构）。
fn capability_strings(value: Option<&Value>) -> Vec<String> {
    let Some(items) = value.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| item.as_str().map(|s| s.trim().to_ascii_lowercase()))
        .filter(|s| !s.is_empty())
        .collect()
}

/// 严格按官方 `fai(A, isEnterprise)` 函数输出：
///   - claude_max → Max
///   - claude_pro → Pro
///   - raven      → isEnterprise ? Enterprise : Team
///   - claude_free / free → Free
fn plan_from_capability_list(caps: &[String], is_enterprise: bool) -> Option<String> {
    if caps.iter().any(|c| c == "claude_max") {
        return Some("Max".to_string());
    }
    if caps.iter().any(|c| c == "claude_pro") {
        return Some("Pro".to_string());
    }
    if caps.iter().any(|c| c == "raven") {
        return Some(if is_enterprise {
            "Enterprise".to_string()
        } else {
            "Team".to_string()
        });
    }
    if caps.iter().any(|c| c == "claude_free" || c == "free") {
        return Some("Free".to_string());
    }
    None
}

pub(super) fn is_desktop_plan_placeholder(value: &str) -> bool {
    matches!(
        value.trim().to_ascii_lowercase().as_str(),
        "claude desktop" | "desktop"
    )
}

// Select one organization before interpreting subscription data. Never combine tenants.
pub(super) fn desktop_plan_organization(profile: &Value) -> Option<&Value> {
    let endpoints = profile.get("endpoints")?;
    let active = read_string_path(profile, &["lastActiveOrg"]);
    let direct = [
        &["bootstrapAppStart", "activeOrganization"][..],
        &["bootstrapAppStart", "active_organization"][..],
        &["bootstrapAppStart", "organization"][..],
        &["accountProfile", "organization"][..],
        &["account", "organization"][..],
    ];
    for path in direct {
        if let Some(org) = path.iter().try_fold(endpoints, |v, key| v.get(*key)) {
            if org.is_object()
                && active
                    .as_deref()
                    .is_none_or(|id| org.get("uuid").and_then(Value::as_str) == Some(id))
            {
                return Some(org);
            }
        }
    }
    for path in [
        &["bootstrapAppStart", "account", "memberships"][..],
        &["accountProfile", "account", "memberships"][..],
        &["accountProfile", "memberships"][..],
        &["account", "account", "memberships"][..],
        &["account", "memberships"][..],
    ] {
        let Some(items) = path
            .iter()
            .try_fold(endpoints, |v, key| v.get(*key))
            .and_then(Value::as_array)
        else {
            continue;
        };
        if let Some(id) = active.as_deref() {
            if let Some(org) = items
                .iter()
                .filter_map(|v| v.get("organization"))
                .find(|org| org.get("uuid").and_then(Value::as_str) == Some(id))
            {
                return Some(org);
            }
        } else if items.len() == 1 {
            return items[0].get("organization");
        }
    }
    None
}

fn desktop_max_subtier_from_rate_limit(sources: &[Option<&Value>]) -> Option<(String, String)> {
    for value in sources.iter().copied().flatten() {
        if let Some(raw) = read_string_path(value, &["rate_limit_tier"]) {
            if let Some(plan) = normalize_desktop_plan_value(Some(raw.clone())) {
                if matches!(plan.as_str(), "Max 5x" | "Max 20x") {
                    return Some((plan, raw));
                }
            }
        }
    }
    None
}

fn refine_desktop_max_plan(
    resolved: (String, Option<String>),
    sources: &[Option<&Value>],
) -> (Option<String>, Option<String>) {
    if resolved.0 == "Max" {
        if let Some((subtier, raw)) = desktop_max_subtier_from_rate_limit(sources) {
            return (Some(subtier), Some(raw));
        }
    }
    (Some(resolved.0), resolved.1)
}

pub(super) fn desktop_plan_from_profile(profile: &Value) -> (Option<String>, Option<String>) {
    let org = desktop_plan_organization(profile);
    let enterprise = org
        .and_then(|v| v.get("organization_type"))
        .and_then(Value::as_str)
        == Some("claude_enterprise")
        || capability_strings(org.and_then(|v| v.get("capabilities")))
            .iter()
            .any(|v| v == "raven_enterprise");
    let endpoints = profile.get("endpoints");
    let subscription = endpoints.and_then(|v| v.get("subscriptionDetails"));
    let nested_subscription = subscription.and_then(|v| v.get("subscription"));
    let usage = endpoints.and_then(|v| v.get("organizationUsage"));
    let account_profile = endpoints.and_then(|v| v.get("accountProfile"));
    let bootstrap = endpoints.and_then(|v| v.get("bootstrapAppStart"));
    // Display names are server-authored labels, including custom enterprise plans.
    for value in [org, subscription, usage, account_profile, bootstrap]
        .into_iter()
        .flatten()
    {
        for key in ["planDisplayName", "plan_display_name"] {
            if let Some(label) = read_string_path(value, &[key]) {
                return (Some(label.clone()), Some(label));
            }
        }
    }

    let sources = [
        org,
        subscription,
        nested_subscription,
        usage,
        account_profile,
        bootstrap,
    ];

    // Explicit paid/subscription tier fields take precedence over rate_limit_tier,
    // because standard Pro accounts still carry `rate_limit_tier = "default_claude_ai"`.
    for value in sources.into_iter().flatten() {
        for key in [
            "paidAccountTier",
            "subscription_type",
            "subscriptionType",
            "plan_type",
            "planType",
            "plan",
            "tier",
        ] {
            if let Some(raw) = read_string_path(value, &[key]) {
                if raw == "raven" {
                    let plan = if enterprise { "Enterprise" } else { "Team" }.to_string();
                    return (Some(plan), Some(raw));
                }
                if let Some(plan) = normalize_desktop_plan_value(Some(raw.clone())) {
                    return refine_desktop_max_plan((plan, Some(raw)), &sources);
                }
            }
        }
    }

    let caps = capability_strings(org.and_then(|v| v.get("capabilities")));
    let cap_plan = plan_from_capability_list(&caps, enterprise);
    if let Some(plan) = cap_plan.as_ref().filter(|plan| plan.as_str() != "Free") {
        return refine_desktop_max_plan((plan.clone(), None), &sources);
    }

    for value in sources.into_iter().flatten() {
        if let Some(raw) = read_string_path(value, &["organization_type"]) {
            if raw == "raven" {
                let plan = if enterprise { "Enterprise" } else { "Team" }.to_string();
                return (Some(plan), Some(raw));
            }
            if let Some(plan) = normalize_desktop_plan_value(Some(raw.clone())) {
                return refine_desktop_max_plan((plan, Some(raw)), &sources);
            }
        }
    }

    if let Some(plan) = cap_plan {
        return (Some(plan), None);
    }

    for value in sources.into_iter().flatten() {
        if let Some(raw) = read_string_path(value, &["rate_limit_tier"]) {
            if let Some(plan) = normalize_desktop_plan_value(Some(raw.clone())) {
                return (Some(plan), Some(raw));
            }
        }
    }

    (None, None)
}

pub(super) fn normalize_cached_desktop_plan_from_raw(account: &mut ClaudeAccount) -> bool {
    if account.auth_mode != ClaudeAuthMode::DesktopOAuth {
        return false;
    }
    let Some(raw) = account.claude_usage_raw.as_ref() else {
        return false;
    };
    let (Some(plan_type), raw_plan) = desktop_plan_from_profile(raw) else {
        return false;
    };
    let mut changed = false;
    if account.plan_type.as_deref() != Some(plan_type.as_str()) {
        account.plan_type = Some(plan_type.clone());
        changed = true;
    }
    if let Some(summary) = account
        .claude_config_raw
        .as_mut()
        .and_then(Value::as_object_mut)
        .and_then(|obj| obj.get_mut("desktopProfile"))
        .and_then(Value::as_object_mut)
        .and_then(|obj| obj.get_mut("webProfileSummary"))
        .and_then(Value::as_object_mut)
    {
        if summary.get("planType").and_then(Value::as_str) != Some(plan_type.as_str()) {
            summary.insert("planType".to_string(), json!(plan_type));
            summary.insert("rawPlan".to_string(), json!(raw_plan));
            changed = true;
        }
    }
    changed
}
