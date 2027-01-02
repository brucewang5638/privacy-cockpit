//! 桌面账号保留自身的扩展字段，切换限制和客户端文件格式由核心库统一处理。
use crate::models::codex::CodexAccount;
use cockpit_core::modules::codex_client_policy as policy;
pub use policy::{align_login_method, profile_key, CHATGPT_PLAN_PROVIDER_ID};

pub fn is_chatgpt_plan_account(account: &CodexAccount) -> bool {
    account.api_provider_id.as_deref() == Some(CHATGPT_PLAN_PROVIDER_ID)
}

pub(crate) fn validate_switch(account: &CodexAccount) -> Result<(), String> {
    let Some(key) = policy::switch_error_key(
        account.api_provider_id.as_deref(),
        account.is_agent_identity_auth(),
        &account.token_source_mode,
    )? else {
        return Ok(());
    };
    Err(super::i18n::translate(&super::config::get_user_config().language, key, &[]))
}

pub(crate) fn oauth_auth_value(account: &CodexAccount) -> Result<serde_json::Value, String> {
    policy::oauth_auth_from_tokens(&account.tokens, account.account_id.as_deref(), account.token_updated_at)
}
