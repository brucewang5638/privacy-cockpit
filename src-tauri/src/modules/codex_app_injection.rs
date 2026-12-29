//! Disabled stub for archived `codex_app_injection` (moved to `legacy-bak/`).
#![allow(dead_code, unused_variables)]

use std::path::Path;
use tauri::AppHandle;

#[derive(Debug, Clone, Default)]
pub struct DesktopResumeAnchor;

pub(crate) enum DesktopStop {
    Previous(Option<uuid::Uuid>),
    AllRunning(Option<crate::modules::codex_session_resume::ActiveDesktopRecovery>),
}

impl DesktopStop {
    pub(crate) fn selected(&self) -> Option<uuid::Uuid> {
        match self {
            Self::Previous(thread) => *thread,
            Self::AllRunning(_) => None,
        }
    }
}

pub enum DesktopActivity {
    Idle,
    Busy,
    Draft,
    Unknown(&'static str),
}

pub(crate) async fn default_desktop_activity() -> DesktopActivity {
    DesktopActivity::Idle
}

pub(crate) mod dialog_data {
    #[derive(Debug, Clone, Default)]
    pub(crate) struct DialogQuery {
        pub(crate) choice: Option<String>,
        pub(crate) binding: Option<String>,
        pub(crate) thread_id: Option<String>,
    }

    pub(crate) fn parse_query(_value: &serde_json::Value) -> Option<DialogQuery> {
        None
    }
}

pub(crate) struct InjectionDialogPoller;
impl InjectionDialogPoller {
    pub(crate) fn new(_home: &std::path::Path) -> Self {
        Self
    }
    pub(crate) fn request(&mut self, _query: Vec<dialog_data::DialogQuery>) {}
    pub(crate) fn collect(&mut self) -> serde_json::Value {
        serde_json::Value::Null
    }
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopRecoveryRow {
    pub(crate) status: &'static str,
}

pub(crate) async fn run_active_desktop_recovery<F, B>(
    _instance_id: &str,
    _pid: u32,
    _port: Option<u16>,
    _batch: B,
    _on_progress: F,
) -> Vec<DesktopRecoveryRow>
where
    F: FnMut(&[DesktopRecoveryRow]),
{
    Vec::new()
}

pub(crate) fn observe_desktop_recovery<F>(
    _pid: u32,
    _port: u16,
    _stop: crate::modules::codex_session_resume::StopWindow,
    _rows: Vec<DesktopRecoveryRow>,
    _on_observed: F,
) where
    F: FnMut(serde_json::Value) + Send + 'static,
{
}

pub(crate) async fn run_desktop_resume<S, A>(
    _instance_id: &str,
    _pid: u32,
    _port: u16,
    _settings: S,
    _anchor: A,
) -> &'static str {
    "unavailable"
}

pub(crate) fn schedule_desktop_resume<S, A>(
    _instance_id: String,
    _pid: u32,
    _port: u16,
    _settings: S,
    _anchor: A,
) {
}

pub(crate) struct LaunchPlan {
    pub(crate) args: Vec<String>,
    pub(crate) port: Option<u16>,
}

pub(crate) fn should_enable_cdp(_bind_account_id: Option<&str>) -> bool {
    false
}

pub(crate) fn profile_uses_api_key(_dir: &Path, _key: &str) -> bool {
    false
}

pub(crate) fn build_launch_args(extra_args: &[String], _cdp_enabled: bool) -> Result<LaunchPlan, String> {
    Ok(LaunchPlan {
        args: extra_args.to_vec(),
        port: None,
    })
}

pub(crate) fn start_for_launched_profile(
    _app: AppHandle,
    _instance_id: String,
    _profile_dir: std::path::PathBuf,
    _port: Option<u16>,
    _bind_account_id: Option<String>,
) {
}

pub(crate) fn stop_all() {}

pub(crate) fn stop_for_profile(_profile_dir: &Path) {}

pub(crate) async fn reload_extensions(
    _pid: Option<u32>,
    _kind: crate::modules::client_extensions::reload::ReloadKind,
) -> crate::modules::client_extensions::reload::ReloadState {
    crate::modules::client_extensions::reload::ReloadState::Unavailable
}

pub(crate) fn cancel_pending_resume(_id: uuid::Uuid) -> bool {
    false
}

pub(crate) fn clear_desktop_resume_retry(_instance_id: &str) {}

pub(crate) async fn capture_active_desktop_threads(
    _quota_since: i64,
) -> Option<Vec<crate::modules::codex_session_resume::ActiveDesktopThread>> {
    None
}

pub(crate) async fn capture_before_desktop_stop(_instance: &str) -> Option<DesktopStop> {
    None
}

pub(crate) async fn capture_before_profile_switch(_instance: &str) -> Option<DesktopStop> {
    None
}

pub(crate) async fn capture_default_desktop_thread() -> Option<uuid::Uuid> {
    None
}

pub(crate) async fn capture_desktop_resume_anchor(
    _thread: uuid::Uuid,
) -> Option<DesktopResumeAnchor> {
    None
}

pub(crate) async fn capture_desktop_thread_for_guardian_repair(
    _instance: &str,
    _profile: std::path::PathBuf,
) -> Option<uuid::Uuid> {
    None
}

pub(crate) async fn record_after_desktop_stop(
    _instance: &str,
    _selection: Option<DesktopStop>,
) {
}

pub(crate) async fn reopen_desktop_thread_after_switch(_pid: u32, _thread: uuid::Uuid) {}

pub(crate) async fn retry_desktop_resume(
    _instance: &str,
    _retry_id: Option<uuid::Uuid>,
) -> &'static str {
    "unavailable"
}

pub(crate) fn schedule_desktop_quota_recovery(_refreshed: Vec<String>) {}

pub(crate) fn restore_running_profiles(_app: AppHandle) -> Result<usize, String> {
    Ok(0)
}

pub(crate) async fn desktop_composers_clear() -> bool {
    true
}

pub(crate) async fn read_t3code_api_service_quota(
) -> Option<Vec<crate::models::t3code::T3CodeQuotaWindowView>> {
    None
}

pub(crate) async fn refresh_t3code_gateway_quota() -> Result<(), &'static str> {
    Err("refreshFailed")
}

pub(crate) fn t3code_gateway_speed(
    _profile: &Path,
    _native_thread_id: &str,
    _model: Option<String>,
) -> Option<serde_json::Value> {
    None
}

pub(crate) async fn t3code_gateway_usage(
    _client: &reqwest::Client,
    _profile: std::path::PathBuf,
    _model: Option<&str>,
    _locale: &str,
) -> Option<serde_json::Value> {
    None
}

pub(crate) fn usage_dialog_labels(_locale: &str) -> serde_json::Value {
    serde_json::Value::Object(Default::default())
}

pub(crate) fn injection_acp_member() -> Option<String> {
    None
}
