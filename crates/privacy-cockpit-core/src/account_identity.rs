//! Unified account identity and active-account recognition model.
//!
//! Strictly separates three distinct facts:
//! 1. `selected_account_id`: the user's explicit selection inside Privacy Cockpit.
//! 2. `local_config`: live read-only inspection of the client's local configuration/credentials.
//! 3. `runtime_client`: live identity of an already-running client process (`not_checked` unless probed).
//!
//! Never collapses distinct failure modes (signed out, unmanaged, conflict, read error,
//! unsupported, not checked) into `None` or empty strings.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ActiveAccountStatus {
    Confirmed,
    SignedOut,
    Unmanaged,
    Conflict,
    ReadError,
    Unsupported,
    #[default]
    NotChecked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObservedAccountIdentity {
    pub status: ActiveAccountStatus,
    pub account_id: Option<String>,
    /// Non-secret masked hint only (e.g. `al***e@ex***e.com`). Never raw tokens or API keys.
    pub display_hint: Option<String>,
    #[serde(default)]
    pub conflict_account_ids: Vec<String>,
    pub reason_code: Option<String>,
    pub detail: Option<String>,
    pub checked_at: Option<i64>,
}

impl ObservedAccountIdentity {
    pub fn confirmed(
        account_id: String,
        display_hint: Option<String>,
        checked_at: i64,
    ) -> Self {
        Self {
            status: ActiveAccountStatus::Confirmed,
            account_id: Some(account_id),
            display_hint,
            conflict_account_ids: Vec::new(),
            reason_code: None,
            detail: None,
            checked_at: Some(checked_at),
        }
    }

    pub fn signed_out(reason_code: &str, detail: impl Into<String>, checked_at: i64) -> Self {
        Self {
            status: ActiveAccountStatus::SignedOut,
            account_id: None,
            display_hint: None,
            conflict_account_ids: Vec::new(),
            reason_code: Some(reason_code.to_string()),
            detail: Some(detail.into()),
            checked_at: Some(checked_at),
        }
    }

    pub fn unmanaged(
        display_hint: Option<String>,
        reason_code: &str,
        detail: impl Into<String>,
        checked_at: i64,
    ) -> Self {
        Self {
            status: ActiveAccountStatus::Unmanaged,
            account_id: None,
            display_hint,
            conflict_account_ids: Vec::new(),
            reason_code: Some(reason_code.to_string()),
            detail: Some(detail.into()),
            checked_at: Some(checked_at),
        }
    }

    pub fn conflict(
        conflict_account_ids: Vec<String>,
        reason_code: &str,
        detail: impl Into<String>,
        checked_at: i64,
    ) -> Self {
        Self {
            status: ActiveAccountStatus::Conflict,
            account_id: None,
            display_hint: None,
            conflict_account_ids,
            reason_code: Some(reason_code.to_string()),
            detail: Some(detail.into()),
            checked_at: Some(checked_at),
        }
    }

    pub fn read_error(reason_code: &str, detail: impl Into<String>, checked_at: i64) -> Self {
        Self {
            status: ActiveAccountStatus::ReadError,
            account_id: None,
            display_hint: None,
            conflict_account_ids: Vec::new(),
            reason_code: Some(reason_code.to_string()),
            detail: Some(detail.into()),
            checked_at: Some(checked_at),
        }
    }

    pub fn unsupported(reason_code: &str, detail: impl Into<String>) -> Self {
        Self {
            status: ActiveAccountStatus::Unsupported,
            account_id: None,
            display_hint: None,
            conflict_account_ids: Vec::new(),
            reason_code: Some(reason_code.to_string()),
            detail: Some(detail.into()),
            checked_at: None,
        }
    }

    pub fn not_checked(reason_code: &str, detail: impl Into<String>) -> Self {
        Self {
            status: ActiveAccountStatus::NotChecked,
            account_id: None,
            display_hint: None,
            conflict_account_ids: Vec::new(),
            reason_code: Some(reason_code.to_string()),
            detail: Some(detail.into()),
            checked_at: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformActiveAccountState {
    pub platform_id: String,
    pub selected_account_id: Option<String>,
    pub local_config: ObservedAccountIdentity,
    pub runtime_client: ObservedAccountIdentity,
}

fn mask_token(raw: &str) -> String {
    let chars: Vec<char> = raw.trim().chars().collect();
    if chars.is_empty() {
        return String::new();
    }
    if chars.len() <= 2 {
        return format!("{}***", chars[0]);
    }
    if chars.len() <= 4 {
        return format!("{}***{}", chars[0], chars[chars.len() - 1]);
    }
    format!(
        "{}{}***{}",
        chars[0],
        chars[1],
        chars[chars.len() - 1]
    )
}

/// Mask an email or identifier safely for display hints without leaking raw identity.
pub fn mask_email_hint(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some((local, domain)) = trimmed.split_once('@') {
        let masked_local = mask_token(local);
        if let Some((host, tld)) = domain.rsplit_once('.') {
            return format!("{masked_local}@{}*.{tld}", host.chars().next().unwrap_or('*'));
        }
        return format!("{masked_local}@{}", mask_token(domain));
    }
    mask_token(trimmed)
}

/// Match strong and fallback candidate IDs against an observed local identity.
///
/// Rules:
/// - 1 strong match -> `Confirmed`
/// - >1 strong matches -> `Conflict`
/// - 0 strong matches, >1 fallback matches -> `Conflict`
/// - 0 strong matches, 1 fallback match (only if caller excluded explicit contradictions) -> `Confirmed`
/// - 0 matches -> `Unmanaged`
pub fn resolve_candidate_match(
    strong_ids: Vec<String>,
    fallback_ids: Vec<String>,
    display_hint: Option<String>,
    unmanaged_code: &str,
    unmanaged_detail: impl Into<String>,
    conflict_code: &str,
    checked_at: i64,
) -> ObservedAccountIdentity {
    if strong_ids.len() == 1 {
        return ObservedAccountIdentity::confirmed(
            strong_ids[0].clone(),
            display_hint,
            checked_at,
        );
    }
    if strong_ids.len() > 1 {
        return ObservedAccountIdentity::conflict(
            strong_ids,
            conflict_code,
            "检测到多个纳管账号同时匹配当前本机登录强标识，请人工核对。",
            checked_at,
        );
    }
    if fallback_ids.len() == 1 {
        return ObservedAccountIdentity::confirmed(
            fallback_ids[0].clone(),
            display_hint,
            checked_at,
        );
    }
    if fallback_ids.len() > 1 {
        return ObservedAccountIdentity::conflict(
            fallback_ids,
            conflict_code,
            "多个纳管账号共享相同邮箱且缺少强标识，无法唯一确认当前账号。",
            checked_at,
        );
    }
    ObservedAccountIdentity::unmanaged(
        display_hint,
        unmanaged_code,
        unmanaged_detail,
        checked_at,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_email_hint_conceals_local_and_host() {
        assert_eq!(mask_email_hint("alice@example.com"), "al***e@e*.com");
        assert_eq!(mask_email_hint("a@b.io"), "a***@b*.io");
        assert_eq!(mask_email_hint(""), "");
        assert_eq!(mask_email_hint("workspace-id-123"), "wo***3");
    }

    #[test]
    fn resolve_candidate_match_covers_confirmed_conflict_and_unmanaged() {
        let confirmed = resolve_candidate_match(
            vec!["acc-1".to_string()],
            vec!["acc-1".to_string(), "acc-2".to_string()],
            Some("al***e@e*.com".to_string()),
            "UNMANAGED",
            "unmanaged",
            "CONFLICT",
            100,
        );
        assert_eq!(confirmed.status, ActiveAccountStatus::Confirmed);
        assert_eq!(confirmed.account_id.as_deref(), Some("acc-1"));

        let strong_conflict = resolve_candidate_match(
            vec!["acc-1".to_string(), "acc-2".to_string()],
            vec![],
            None,
            "UNMANAGED",
            "unmanaged",
            "CONFLICT",
            100,
        );
        assert_eq!(strong_conflict.status, ActiveAccountStatus::Conflict);
        assert_eq!(strong_conflict.conflict_account_ids, vec!["acc-1", "acc-2"]);

        let fallback_conflict = resolve_candidate_match(
            vec![],
            vec!["acc-1".to_string(), "acc-2".to_string()],
            Some("al***e@e*.com".to_string()),
            "UNMANAGED",
            "unmanaged",
            "CONFLICT",
            100,
        );
        assert_eq!(fallback_conflict.status, ActiveAccountStatus::Conflict);
        assert_eq!(fallback_conflict.conflict_account_ids.len(), 2);

        let fallback_unique = resolve_candidate_match(
            vec![],
            vec!["acc-solo".to_string()],
            Some("so***o@e*.com".to_string()),
            "UNMANAGED",
            "unmanaged",
            "CONFLICT",
            100,
        );
        assert_eq!(fallback_unique.status, ActiveAccountStatus::Confirmed);
        assert_eq!(fallback_unique.account_id.as_deref(), Some("acc-solo"));

        let unmanaged = resolve_candidate_match(
            vec![],
            vec![],
            Some("ne***w@e*.com".to_string()),
            "CODEX_UNMANAGED_LOGIN",
            "not managed",
            "CONFLICT",
            100,
        );
        assert_eq!(unmanaged.status, ActiveAccountStatus::Unmanaged);
        assert_eq!(unmanaged.account_id, None);
        assert_eq!(unmanaged.reason_code.as_deref(), Some("CODEX_UNMANAGED_LOGIN"));
    }

    #[test]
    fn contract_json_matches_ts_schema() {
        let statuses = [
            (ActiveAccountStatus::Confirmed, "confirmed"),
            (ActiveAccountStatus::SignedOut, "signed_out"),
            (ActiveAccountStatus::Unmanaged, "unmanaged"),
            (ActiveAccountStatus::Conflict, "conflict"),
            (ActiveAccountStatus::ReadError, "read_error"),
            (ActiveAccountStatus::Unsupported, "unsupported"),
            (ActiveAccountStatus::NotChecked, "not_checked"),
        ];
        for (variant, expected) in statuses {
            let encoded = serde_json::to_value(variant).expect("serialize status");
            assert_eq!(encoded.as_str(), Some(expected));
        }

        let state = PlatformActiveAccountState {
            platform_id: "codex".to_string(),
            selected_account_id: Some("sel-1".to_string()),
            local_config: ObservedAccountIdentity::confirmed(
                "loc-1".to_string(),
                Some("al***e@e*.com".to_string()),
                1700000000,
            ),
            runtime_client: ObservedAccountIdentity::not_checked(
                "RUNTIME_PROCESS_NOT_PROBED",
                "not probed",
            ),
        };
        let v = serde_json::to_value(&state).expect("serialize state");
        let obj = v.as_object().expect("root object");
        for key in ["platformId", "selectedAccountId", "localConfig", "runtimeClient"] {
            assert!(obj.contains_key(key), "missing key {key}");
        }
        let lc = obj["localConfig"].as_object().expect("localConfig object");
        for key in [
            "status",
            "accountId",
            "displayHint",
            "conflictAccountIds",
            "reasonCode",
            "detail",
            "checkedAt",
        ] {
            assert!(lc.contains_key(key), "missing localConfig key {key}");
        }
        assert_eq!(lc["status"], "confirmed");
        assert_eq!(obj["runtimeClient"]["status"], "not_checked");
    }
}
