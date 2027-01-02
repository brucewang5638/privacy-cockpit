//! Same-address logins may represent different Codex workspaces. Validate the
//! original record before the OAuth writer touches credentials or its index.
use super::{
    decode_jwt_payload, extract_chatgpt_account_id_from_access_token,
    extract_chatgpt_organization_id_from_access_token, normalize_optional_ref, CodexAccount,
};

pub const MISMATCH: &str = "CODEX_OAUTH_RESTART_REQUIRED: CODEX_OAUTH_WORKSPACE_MISMATCH";

/// 只借用身份比对所需字段，不复制凭据，也不要求桌面和 CLI 的账号模型完全相同。
pub struct SavedLogin<'a> {
    pub tokens: &'a crate::models::codex::CodexTokens,
    pub user_id: Option<&'a str>,
    pub account_id: Option<&'a str>,
    pub organization_id: Option<&'a str>,
}

impl<'a> From<&'a CodexAccount> for SavedLogin<'a> {
    fn from(account: &'a CodexAccount) -> Self {
        Self {
            tokens: &account.tokens,
            user_id: account.user_id.as_deref(),
            account_id: account.account_id.as_deref(),
            organization_id: account.organization_id.as_deref(),
        }
    }
}

pub fn verify<'a>(
    saved: impl Into<SavedLogin<'a>>,
    user: Option<&str>,
    workspace: Option<&str>,
    organization: Option<&str>,
    merging_records: bool,
) -> Result<(), String> {
    let saved = saved.into();
    // Prefer the same token claims the writer uses, falling back per field
    // for older records with incomplete or no longer readable ID tokens.
    let auth = decode_jwt_payload(&saved.tokens.id_token)
        .ok()
        .and_then(|p| p.auth_data);
    let old_user = auth
        .as_ref()
        .and_then(|a| normalize_optional_ref(a.chatgpt_user_id.as_deref()))
        .or_else(|| normalize_optional_ref(saved.user_id));
    let old_workspace = extract_chatgpt_account_id_from_access_token(&saved.tokens.access_token)
        .or_else(|| {
            auth.as_ref()
                .and_then(|a| normalize_optional_ref(a.account_id.as_deref()))
        })
        .or_else(|| normalize_optional_ref(saved.account_id));
    let old_org = extract_chatgpt_organization_id_from_access_token(&saved.tokens.access_token)
        .or_else(|| {
            auth.as_ref()
                .and_then(|a| normalize_optional_ref(a.organization_id.as_deref()))
        })
        .or_else(|| normalize_optional_ref(saved.organization_id));
    let conflict = |old: &Option<String>, new: Option<&str>| {
        old.as_deref()
            .zip(normalize_optional_ref(new).as_deref())
            .is_some_and(|(a, b)| a != b)
    };
    // Missing historical fields alone do not block an in-place refresh.
    // Removing a second record does require proof of the same workspace.
    if conflict(&old_user, user)
        || conflict(&old_workspace, workspace)
        || conflict(&old_org, organization)
        || (merging_records
            && (old_workspace.is_none() || normalize_optional_ref(workspace).is_none()))
    {
        return Err(MISMATCH.into());
    }
    Ok(())
}
