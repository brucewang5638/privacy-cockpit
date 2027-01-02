//! 账号文件仅保留识别当前组织、套餐与额度所需的响应字段。
use serde_json::Value;

fn slim_organization_object(org: &Value) -> Value {
    let Some(obj) = org.as_object() else {
        return Value::Null;
    };
    let mut slim = serde_json::Map::new();
    for key in [
        "uuid",
        "name",
        "organization_type",
        "rate_limit_tier",
        "capabilities",
        "plan_display_name",
        "planDisplayName",
        "paidAccountTier",
        "subscription_type",
    ] {
        if let Some(v) = obj.get(key) {
            slim.insert(key.to_string(), v.clone());
        }
    }
    Value::Object(slim)
}

fn slim_membership_entry(membership: &Value) -> Value {
    let mut slim = serde_json::Map::new();
    if let Some(org) = membership.get("organization") {
        slim.insert("organization".to_string(), slim_organization_object(org));
    }
    Value::Object(slim)
}

fn slim_account_object(value: &Value) -> Option<Value> {
    let obj = value.as_object()?;
    let mut slim = serde_json::Map::new();
    for key in [
        "email_address",
        "email",
        "uuid",
        "full_name",
        "display_name",
        "paidAccountTier",
        "planDisplayName",
        "plan_display_name",
    ] {
        if let Some(v) = obj.get(key) {
            slim.insert(key.to_string(), v.clone());
        }
    }
    if let Some(memberships) = obj.get("memberships").and_then(|v| v.as_array()) {
        let trimmed: Vec<Value> = memberships.iter().map(slim_membership_entry).collect();
        slim.insert("memberships".to_string(), Value::Array(trimmed));
    }
    Some(Value::Object(slim))
}

/// accountProfile / account 端点响应瘦身：只保留邮箱、uuid、全名、organization、嵌套 account.memberships。
fn slim_account_profile_payload(value: &Value) -> Option<Value> {
    let obj = value.as_object()?;
    let mut slim = serde_json::Map::new();
    for key in [
        "email_address",
        "email",
        "uuid",
        "full_name",
        "display_name",
        "paidAccountTier",
        "planDisplayName",
        "plan_display_name",
    ] {
        if let Some(v) = obj.get(key) {
            slim.insert(key.to_string(), v.clone());
        }
    }
    if let Some(memberships) = obj.get("memberships").and_then(Value::as_array) {
        slim.insert(
            "memberships".to_string(),
            Value::Array(memberships.iter().map(slim_membership_entry).collect()),
        );
    }
    if let Some(org) = obj.get("organization") {
        slim.insert("organization".to_string(), slim_organization_object(org));
    }
    if let Some(account) = obj.get("account") {
        if let Some(slim_account) = slim_account_object(account) {
            slim.insert("account".to_string(), slim_account);
        }
    }
    Some(Value::Object(slim))
}

/// bootstrapAppStart 瘦身：只保留 active_organization 与 account.memberships。
fn slim_bootstrap_payload(value: &Value) -> Option<Value> {
    let obj = value.as_object()?;
    let mut slim = serde_json::Map::new();
    for key in ["paidAccountTier", "planDisplayName", "plan_display_name"] {
        if let Some(value) = obj.get(key) {
            slim.insert(key.to_string(), value.clone());
        }
    }
    for org_key in ["activeOrganization", "active_organization", "organization"] {
        if let Some(org) = obj.get(org_key) {
            slim.insert(org_key.to_string(), slim_organization_object(org));
        }
    }
    if let Some(account) = obj.get("account") {
        if let Some(slim_account) = slim_account_object(account) {
            slim.insert("account".to_string(), slim_account);
        }
    }
    if slim.is_empty() {
        None
    } else {
        Some(Value::Object(slim))
    }
}

/// 生成可安全写入 claude_usage_raw / 导出的 webProfile 瘦身副本。
pub(super) fn slim_web_profile_for_storage(profile: &Value) -> Value {
    let mut slim = serde_json::Map::new();
    for key in ["version", "fetchContext", "fetchedAt", "lastActiveOrg"] {
        if let Some(v) = profile.get(key) {
            slim.insert(key.to_string(), v.clone());
        }
    }
    if let Some(errors) = profile.get("errors") {
        slim.insert("errors".to_string(), errors.clone());
    }
    if let Some(endpoints) = profile.get("endpoints").and_then(|v| v.as_object()) {
        let mut slim_endpoints = serde_json::Map::new();
        // 额度与订阅响应体量可控，原样保留（后续字段识别/展示都靠它）。
        for key in [
            "organizationUsage",
            "subscriptionDetails",
            "overageSpendLimit",
        ] {
            if let Some(v) = endpoints.get(key) {
                slim_endpoints.insert(key.to_string(), v.clone());
            }
        }
        if let Some(ap) = endpoints
            .get("accountProfile")
            .and_then(slim_account_profile_payload)
        {
            slim_endpoints.insert("accountProfile".to_string(), ap);
        }
        if let Some(acc) = endpoints
            .get("account")
            .and_then(slim_account_profile_payload)
        {
            slim_endpoints.insert("account".to_string(), acc);
        }
        if let Some(boot) = endpoints
            .get("bootstrapAppStart")
            .and_then(slim_bootstrap_payload)
        {
            slim_endpoints.insert("bootstrapAppStart".to_string(), boot);
        }
        slim.insert("endpoints".to_string(), Value::Object(slim_endpoints));
    }
    Value::Object(slim)
}

#[test]
fn claude_profile_storage_excludes_unrelated_endpoints() {
    let input = serde_json::json!({"endpoints":{
        "organizationUsage":{"weekly":35},"subscriptionDetails":{"plan":"pro"},
        "unrelated":{"data":42}
    }, "privateContext":"discard"});
    let slim = slim_web_profile_for_storage(&input);
    assert_eq!(slim["endpoints"]["organizationUsage"]["weekly"], 35);
    assert_eq!(slim["endpoints"]["subscriptionDetails"]["plan"], "pro");
    assert!(slim.get("privateContext").is_none());
    assert!(slim["endpoints"].get("unrelated").is_none());
}
