use crate::models::codex::{
    CodexAccount, CodexApiModelMapping, CodexApiProviderMode, CodexAppSpeed, CodexAppSpeedConfig,
    CodexQuickConfig, CodexQuota, CodexTokens,
};
use crate::models::codex_local_access::{
    CodexLocalAccessTestFailure, CodexLocalAccessTestResult,
};
use crate::modules::{
    account, codex_account, codex_local_access, codex_oauth, codex_quota, codex_session_visibility,
    codex_speed, config, grok_account, hermes_auth, logger,
    openclaw_auth, opencode_auth, process,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use crate::modules::codex_launch_identity as identity;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tauri::Emitter;
use tauri_plugin_opener::OpenerExt;

// 命令入口只转换参数和返回结果。两种平台的批量删除任务由 account_batch_delete 统一协调。
#[path = "codex_active_switch.rs"]
pub(crate) mod active_switch;
include!("codex_account_commands.rs");
include!("codex_reset_automation_commands.rs");
include!("codex_path_recovery_commands.rs");
include!("codex_model_provider_commands.rs");
include!("codex_temp_login_commands.rs");

include!("codex_recycle_bin_commands.rs");
