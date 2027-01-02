//! 身份判断与重复账号的字段合并是纯规则，不访问磁盘或修改当前选择。
use super::{is_desktop_plan_placeholder, normalize_non_empty};
use crate::models::claude::{ClaudeAccount, ClaudeAuthMode};
use std::collections::BTreeSet;

pub(super) fn normalized_account_uuid(account: &ClaudeAccount) -> Option<String> {
    account
        .account_uuid
        .as_deref()
        .and_then(|value| normalize_non_empty(Some(value)))
        .map(|value| value.to_ascii_lowercase())
}

pub(super) fn normalized_account_email(account: &ClaudeAccount) -> Option<String> {
    normalize_non_empty(Some(account.email.as_str()))
        .filter(|value| value.contains('@'))
        .map(|value| value.to_ascii_lowercase())
}

pub(super) fn is_real_email(value: &str) -> bool {
    value
        .split_once('@')
        .map(|(_, domain)| domain.contains('.'))
        .unwrap_or(false)
}

fn same_member(a: &ClaudeAccount, b: &ClaudeAccount) -> bool {
    // 双方都有 UUID 时以它为准，不能用相同邮箱覆盖不相同的 UUID。
    match (normalized_account_uuid(a), normalized_account_uuid(b)) {
        (Some(left), Some(right)) => left == right,
        _ => matches!((normalized_account_email(a), normalized_account_email(b)),
            (Some(left), Some(right)) if left == right),
    }
}

pub(super) fn desktop_accounts_same_identity(a: &ClaudeAccount, b: &ClaudeAccount) -> bool {
    a.auth_mode == ClaudeAuthMode::DesktopOAuth
        && b.auth_mode == ClaudeAuthMode::DesktopOAuth
        && same_member(a, b)
}

pub(super) fn cli_accounts_same_identity(a: &ClaudeAccount, b: &ClaudeAccount) -> bool {
    let code_login = |account: &ClaudeAccount| {
        matches!(
            account.auth_mode,
            ClaudeAuthMode::OAuth | ClaudeAuthMode::SetupToken
        )
    };
    code_login(a) && code_login(b) && same_member(a, b)
}

fn merge_tags(left: Option<Vec<String>>, right: Option<Vec<String>>) -> Option<Vec<String>> {
    let mut tags = BTreeSet::new();
    for tag in left
        .into_iter()
        .flatten()
        .chain(right.into_iter().flatten())
    {
        let normalized = tag.trim();
        if !normalized.is_empty() {
            tags.insert(normalized.to_string());
        }
    }
    (!tags.is_empty()).then(|| tags.into_iter().collect())
}

pub(super) fn choose_desktop_duplicate_base<'a>(
    left: &'a ClaudeAccount,
    right: &'a ClaudeAccount,
    current_id: Option<&str>,
) -> &'a ClaudeAccount {
    if current_id == Some(left.id.as_str()) {
        return left;
    }
    if current_id == Some(right.id.as_str()) {
        return right;
    }
    let left_score = (left.last_used, left.created_at);
    let right_score = (right.last_used, right.created_at);
    if right_score > left_score {
        right
    } else {
        left
    }
}

pub(super) fn merge_desktop_account_fields(
    base: &ClaudeAccount,
    incoming: &ClaudeAccount,
) -> ClaudeAccount {
    let mut merged = base.clone();
    if is_real_email(&incoming.email) || !is_real_email(&merged.email) {
        merged.email = incoming.email.clone();
    }
    if incoming.account_uuid.is_some() {
        merged.account_uuid = incoming.account_uuid.clone();
    }
    if incoming.organization_uuid.is_some() {
        merged.organization_uuid = incoming.organization_uuid.clone();
    }
    if incoming
        .organization_name
        .as_deref()
        .and_then(|value| normalize_non_empty(Some(value)))
        .map(|value| !value.eq_ignore_ascii_case("Claude"))
        .unwrap_or(false)
    {
        merged.organization_name = incoming.organization_name.clone();
    }
    if incoming.plan_type.is_some() {
        merged.plan_type = incoming.plan_type.clone();
    } else if merged
        .plan_type
        .as_deref()
        .map(is_desktop_plan_placeholder)
        .unwrap_or(false)
    {
        merged.plan_type = None;
    }
    if incoming.avatar_url.is_some() {
        merged.avatar_url = incoming.avatar_url.clone();
    }
    if incoming.profile_updated_at.is_some() {
        merged.profile_updated_at = incoming.profile_updated_at;
    }
    if incoming.quota.is_some() {
        merged.quota = incoming.quota.clone();
    }
    if incoming.usage_updated_at.is_some() {
        merged.usage_updated_at = incoming.usage_updated_at;
    }
    if incoming.usage_last_attempt_at.is_some() {
        merged.usage_last_attempt_at = incoming.usage_last_attempt_at;
    }
    merged.quota_error = incoming.quota_error.clone();
    merged.status = incoming.status.clone();
    merged.status_reason = incoming.status_reason.clone();
    if incoming.desktop_profile_dir.is_some() {
        merged.desktop_profile_dir = incoming.desktop_profile_dir.clone();
    }
    if incoming.desktop_profile_imported_at.is_some() {
        merged.desktop_profile_imported_at = incoming.desktop_profile_imported_at;
    }
    if incoming.claude_credentials_raw.is_some() {
        merged.claude_credentials_raw = incoming.claude_credentials_raw.clone();
    }
    if incoming.claude_config_raw.is_some() {
        merged.claude_config_raw = incoming.claude_config_raw.clone();
    }
    if incoming.claude_usage_raw.is_some() {
        merged.claude_usage_raw = incoming.claude_usage_raw.clone();
    }
    merged.tags = merge_tags(merged.tags.take(), incoming.tags.clone());
    if incoming.account_note.is_some() {
        merged.account_note = incoming.account_note.clone();
    }
    merged.created_at = merged.created_at.min(incoming.created_at);
    merged.last_used = merged.last_used.max(incoming.last_used);
    merged.last_switched_at = merged.last_switched_at.max(incoming.last_switched_at);
    merged
}

#[cfg(test)]
mod tests {
    use super::*;
    fn member(mode: &str, uuid: Option<&str>) -> ClaudeAccount {
        serde_json::from_value(serde_json::json!({
            "id":mode, "auth_mode":mode, "email":"Same@example.test", "account_uuid":uuid, "created_at":1, "last_used":2
        })).unwrap()
    }

    #[test]
    fn claude_identity_never_merges_clients_or_overrides_a_uuid_mismatch() {
        let code = member("oauth", Some("first"));
        let desktop = member("desktop_oauth", Some("first"));
        for other in ["desktop_gateway", "api_key", "desktop_oauth"] {
            assert!(!cli_accounts_same_identity(
                &code,
                &member(other, Some("first"))
            ));
        }
        assert!(!desktop_accounts_same_identity(&desktop, &code));
        assert!(!desktop_accounts_same_identity(
            &desktop,
            &member("desktop_oauth", Some("second"))
        ));
        assert!(cli_accounts_same_identity(
            &code,
            &member("setup_token", Some(" FIRST "))
        ));
        let mut same = member("desktop_oauth", None);
        same.email = " same@example.test ".into();
        assert!(desktop_accounts_same_identity(&desktop, &same));
    }

    #[test]
    fn claude_merge_keeps_current_id_and_combines_history_and_tags() {
        let mut current = member("desktop_oauth", None);
        current.tags = Some(vec!["A".into()]);
        current.last_switched_at = Some(42);
        let mut imported = current.clone();
        imported.id = "new".into();
        imported.last_used = 99;
        imported.last_switched_at = None;
        imported.tags = Some(vec![" A ".into(), "B".into()]);
        let base = choose_desktop_duplicate_base(&imported, &current, Some(&current.id));
        let saved = merge_desktop_account_fields(base, &imported);
        assert_eq!(saved.id, current.id);
        assert_eq!(saved.last_used, 99);
        assert_eq!(saved.last_switched_at, Some(42));
        assert_eq!(saved.tags.unwrap(), vec!["A", "B"]);
    }
}
