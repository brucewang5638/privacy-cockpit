// 只读列表、Cookie 临时副本和 OAuth 并发更新各自约束可写范围。
mod code_login;
mod desktop_local_profile;
#[path = "claude_account_desktop_plan.rs"]
mod desktop_plan;
mod desktop_usage;
mod desktop_web_profile;
mod profile_storage;

use desktop_local_profile::{apply_desktop_local_profile, read_desktop_local_profile};
use desktop_plan::{
    first_string_path_candidates, is_desktop_plan_placeholder,
    normalize_cached_desktop_plan_from_raw, normalize_desktop_plan_value,
};
use desktop_usage::{
    desktop_web_usage_to_quota, normalize_cached_desktop_quota_from_raw, usage_to_quota,
};
use desktop_web_profile::{
    apply_desktop_web_profile, desktop_account_has_real_profile_data,
    desktop_web_profile_error_message, desktop_web_usage_error_code,
    desktop_web_usage_error_message, set_desktop_usage_error, DESKTOP_USAGE_FAILED_CODE,
};
mod cookie_snapshot;
mod desktop_login;
mod desktop_snapshot;
#[cfg(test)]
use desktop_snapshot::desktop_profile_has_snapshot_items;
use desktop_snapshot::{backup_current_desktop_profile, copy_desktop_profile_snapshot};
#[path = "claude_desktop_probe_process.rs"]
mod desktop_probe_process;
mod desktop_process;
#[cfg(all(test, unix))]
use desktop_process::check_claude_open_result;
use desktop_process::{
    launch_default_claude_desktop, launch_platform_desktop_auth_helper_with_args_and_progress,
    quit_claude_desktop_for_profile_write,
};
mod json_import;

use code_login::sync_cli_account_from_config_dir;
pub use code_login::{
    import_cli_from_config_dir, import_cli_from_local, sync_cli_account_from_config_dir_if_same,
};
pub use desktop_login::{
    cancel_desktop_login, complete_desktop_login, open_desktop_verification_window,
    start_desktop_login,
};
pub use json_import::{import_from_json, ClaudeJsonImportResult};
mod identity;
mod list;
#[cfg(test)]
mod list_tests;
mod oauth_updates;
mod repository;

use cookie_snapshot::{
    copy_desktop_cookie_files, copy_readonly_snapshot_file, ensure_desktop_verification_profile,
    open_desktop_cookie_snapshot,
};
use identity::{
    cli_accounts_same_identity, is_real_email, normalized_account_email, normalized_account_uuid,
};
use oauth_updates::{
    save_oauth_quota_result, update_oauth_account_if_current, ClaudeQuotaRefreshGuard,
};
pub use repository::{
    accounts_index_path_string, list_accounts, list_accounts_checked, load_account, remove_account,
    remove_accounts, sync_sponsor_base_urls, touch_last_used, update_account_note,
    update_account_plan, update_account_tags,
};
use repository::{load_index, save_account_and_index, save_desktop_account_with_dedupe};

// 其余分片仍依赖父模块私有符号，按业务逐步迁移。
include!("claude_account_core_storage.rs");
include!("claude_account_oauth_provider.rs");
include!("claude_account_desktop_profile.rs");
include!("claude_account_desktop_maintenance.rs");
include!("claude_account_desktop_restore.rs");

include!("claude_account_desktop_auth.rs");
include!("claude_account_cli_sync.rs");

#[cfg(any(test, target_os = "macos", target_os = "windows"))]
#[path = "claude_desktop_code_sessions.rs"]
mod desktop_code_sessions;
