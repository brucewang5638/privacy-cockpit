//! Codex 账号入口。配置读写与远程检查独立编译，通过此处保留原命令接口。
include!("codex_account_provider.rs");
include!("codex_account_grok_provider.rs");
include!("codex_account_zcode_provider.rs");
include!("codex_account_workbuddy_provider.rs");
#[path = "codex_account_check.rs"]
mod check;
use check::fetch_remote_account_profile;
include!("codex_account_model_retirement.rs");
include!("codex_account_model_catalog.rs");
include!("codex_account_official_model_sync.rs");
#[path = "codex_account_context_management.rs"]
mod context_management;
pub(crate) use context_management::read_context_management_experimental_mode_from_doc;
pub use context_management::save_context_management_for_base_dir;
#[path = "codex_account_model_instructions.rs"]
mod model_instructions;
use model_instructions::CODEX_MODEL_INSTRUCTIONS_FILE_KEY;
pub use model_instructions::{CodexModelInstructionsSetting, read_model_instructions_setting, save_model_instructions_setting};
#[path = "codex_account_subagent_defaults.rs"]
mod subagent_defaults;
pub use subagent_defaults::{CodexSubagentDefaults, read_subagent_defaults, save_subagent_defaults};
include!("codex_account_storage_locks.rs");
include!("codex_account_token_refresh.rs");
#[path = "codex_account_revoked_access.rs"]
mod revoked_access;
use revoked_access::reject_known_access_token_revocation;
pub(crate) use revoked_access::{account_has_known_access_token_revocation, observe_known_access_token_revocation};
#[path = "codex_account_routing_cache.rs"]
mod routing_cache;
include!("codex_account_index.rs");
#[path = "codex_account_discovery.rs"]
mod discovery;
include!("codex_account_quota_sync.rs");
include!("codex_account_lifecycle.rs");
pub use crate::modules::codex_client_policy::is_chatgpt_plan_account;

pub(crate) fn reject_chatgpt_plan_client_injection(account: &CodexAccount) -> Result<(), String> {
    if is_chatgpt_plan_account(account) {
        Err("CHATGPT_PLAN_API_SERVICE_ONLY".into())
    } else {
        Ok(())
    }
}
include!("codex_account_recycle_bin.rs");
include!("codex_account_authority_sync.rs");
#[cfg(target_os = "windows")]
use crate::modules::codex_config_format::read_codex_config_doc_from_str as parse_windows_credentials_config;
#[cfg(windows)]
use cockpit_core::modules::windows_auth_store;
use cockpit_core::modules::codex_account::codex_login_metadata;
use cockpit_core::modules::codex_account::reauth_identity;

impl<'a> From<&'a CodexAccount> for reauth_identity::SavedLogin<'a> {
    fn from(account: &'a CodexAccount) -> Self {
        Self {
            tokens: &account.tokens,
            user_id: account.user_id.as_deref(),
            account_id: account.account_id.as_deref(),
            organization_id: account.organization_id.as_deref(),
        }
    }
}
include!("codex_account_projection.rs");
include!("codex_account_runtime_switch.rs");
include!("codex_account_import.rs");

#[cfg(test)]
#[path = "codex_ssh_relay_projection_tests.rs"]
mod ssh_relay_projection_tests;

#[cfg(test)]
#[path = "codex_account_api_service_switch_tests.rs"]
mod api_service_switch_tests;

include!("codex_account_mutations_quota.rs");
#[path = "codex_switch_order.rs"]
mod switch_order;
