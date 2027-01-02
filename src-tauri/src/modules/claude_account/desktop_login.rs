//! Claude Desktop 的临时登录会话。只有本模块知道如何恢复、完成或撤销登录。
use super::desktop_process::{
    launch_interactive_helper, stop_desktop_login_helper, DesktopLoginHelper,
};
use super::desktop_snapshot::import_desktop_profile_snapshot;
use super::{
    desktop_auth_export_path, emit_desktop_login_progress, ensure_desktop_verification_profile,
    generate_random_url_token, get_desktop_login_root_dir, load_account, normalize_non_empty,
    now_ts, remove_path_if_exists, rewrite_desktop_cookies_with_exported_plaintext,
    wait_for_desktop_auth_export_logged_in, ClaudeAccount, ClaudeAuthMode,
    ClaudeDesktopLoginProgressContext, CLAUDE_DESKTOP_AUTH_EXPORT_FILE,
    CLAUDE_DESKTOP_AUTH_STATUS_FILE, CLAUDE_DESKTOP_LOGIN_STATE_FILE,
    CLAUDE_DESKTOP_LOGIN_TIMEOUT_SECONDS,
};
use crate::models::claude::ClaudeDesktopLoginStartResponse;
use crate::modules::{logger, oauth_pending_state};
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, sync::Mutex};
use tauri::AppHandle;

static CLAUDE_PENDING_DESKTOP_LOGIN: std::sync::LazyLock<
    Mutex<Option<PendingClaudeDesktopLoginState>>,
> = std::sync::LazyLock::new(|| Mutex::new(None));

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PendingClaudeDesktopLoginState {
    login_id: String,
    user_data_dir: PathBuf,
    #[serde(default)]
    status_file: PathBuf,
    #[serde(default)]
    export_file: PathBuf,
    #[serde(default)]
    helper_pid: Option<u32>,
    #[serde(skip)]
    helper: Option<DesktopLoginHelper>,
    expires_at: i64,
    cancelled: bool,
}

fn to_desktop_login_start_response(
    state: &PendingClaudeDesktopLoginState,
) -> ClaudeDesktopLoginStartResponse {
    ClaudeDesktopLoginStartResponse {
        login_id: state.login_id.clone(),
        user_data_dir: state.user_data_dir.to_string_lossy().to_string(),
        expires_in: state
            .expires_at
            .saturating_sub(now_ts())
            .max(0)
            .try_into()
            .unwrap_or(0),
        interval_seconds: 2,
    }
}

// 在同一临界区更新内存和恢复文件，避免较早的清理覆盖新会话。
fn persist_pending(state: Option<&PendingClaudeDesktopLoginState>) {
    let result = match state {
        Some(value) => oauth_pending_state::save(CLAUDE_DESKTOP_LOGIN_STATE_FILE, value),
        None => oauth_pending_state::clear(CLAUDE_DESKTOP_LOGIN_STATE_FILE),
    };
    if let Err(error) = result {
        logger::log_warn(&format!(
            "[Claude] 持久化登录 pending 状态失败，已忽略: {}",
            error
        ));
    }
}

impl PendingClaudeDesktopLoginState {
    fn recoverable_at(&self, now: i64) -> bool {
        !self.cancelled && now <= self.expires_at
    }
}

fn load_pending_desktop_login_from_disk() -> Option<PendingClaudeDesktopLoginState> {
    match oauth_pending_state::load::<PendingClaudeDesktopLoginState>(
        CLAUDE_DESKTOP_LOGIN_STATE_FILE,
    ) {
        Ok(Some(state)) => {
            if !state.recoverable_at(now_ts()) {
                let _ = oauth_pending_state::clear(CLAUDE_DESKTOP_LOGIN_STATE_FILE);
                None
            } else {
                Some(state)
            }
        }
        Ok(None) => None,
        Err(error) => {
            logger::log_warn(&format!(
                "[Claude] 读取登录 pending 状态失败，已忽略: {}",
                error
            ));
            let _ = oauth_pending_state::clear(CLAUDE_DESKTOP_LOGIN_STATE_FILE);
            None
        }
    }
}

fn hydrate_pending_desktop_login_if_missing() {
    if let Ok(mut guard) = CLAUDE_PENDING_DESKTOP_LOGIN.lock() {
        if guard.is_none() {
            *guard = load_pending_desktop_login_from_disk();
        }
    }
}

fn get_pending_desktop_login_for(login_id: &str) -> Result<PendingClaudeDesktopLoginState, String> {
    hydrate_pending_desktop_login_if_missing();
    let state = CLAUDE_PENDING_DESKTOP_LOGIN
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().cloned())
        .ok_or_else(|| "Claude 登录流程不存在，请重新开始".to_string())?;
    if state.login_id != login_id {
        return Err("Claude 登录会话已变更，请重新开始".to_string());
    }
    if state.cancelled {
        return Err("Claude 登录已取消".to_string());
    }
    if now_ts() > state.expires_at {
        discard_pending(Some(login_id));
        return Err("Claude 登录已超时，请重新开始".to_string());
    }
    Ok(state)
}

fn take_matching(
    slot: &mut Option<PendingClaudeDesktopLoginState>,
    expected: Option<&str>,
) -> Option<PendingClaudeDesktopLoginState> {
    let current = &slot.as_ref()?.login_id;
    if expected.is_some_and(|id| id != current) {
        return None;
    }
    slot.take()
}

fn discard_pending(expected: Option<&str>) -> Option<PendingClaudeDesktopLoginState> {
    let mut slot = CLAUDE_PENDING_DESKTOP_LOGIN.lock().ok()?;
    let state = take_matching(&mut slot, expected)?;
    persist_pending(None);
    Some(state)
}

// 进程停止与目录清理必须在释放会话锁之后执行。
fn cleanup_cancelled(state: PendingClaudeDesktopLoginState) {
    stop_desktop_login_helper(
        state.helper.as_ref(),
        state.helper_pid,
        &state.user_data_dir,
    );
    let _ = remove_path_if_exists(&state.user_data_dir);
}

pub fn start_desktop_login(
    app: Option<AppHandle>,
    progress_id: Option<String>,
) -> Result<ClaudeDesktopLoginStartResponse, String> {
    let progress = app
        .zip(progress_id.and_then(|value| normalize_non_empty(Some(&value))))
        .map(|(app, progress_id)| ClaudeDesktopLoginProgressContext { app, progress_id });
    emit_desktop_login_progress(progress.as_ref(), "start", Some(0.0), None, None);
    let _ = cancel_desktop_login(None);
    let login_id = generate_random_url_token(18);
    let user_data_dir = get_desktop_login_root_dir()?.join(&login_id);
    let status_file = user_data_dir.join(CLAUDE_DESKTOP_AUTH_STATUS_FILE);
    let export_file = user_data_dir.join(CLAUDE_DESKTOP_AUTH_EXPORT_FILE);
    remove_path_if_exists(&user_data_dir)?;
    fs::create_dir_all(&user_data_dir)
        .map_err(|e| format!("创建 Claude 登录 profile 失败: {}", e))?;
    emit_desktop_login_progress(progress.as_ref(), "profile", Some(1.0), None, None);
    let helper = launch_interactive_helper(
        &user_data_dir,
        &status_file,
        &export_file,
        "auth",
        progress.as_ref(),
    )?;
    let pending = PendingClaudeDesktopLoginState {
        login_id,
        user_data_dir,
        status_file,
        export_file,
        helper_pid: helper.lock().ok().map(|child| child.id()),
        helper: Some(helper.clone()),
        expires_at: now_ts() + CLAUDE_DESKTOP_LOGIN_TIMEOUT_SECONDS,
        cancelled: false,
    };
    let response = to_desktop_login_start_response(&pending);
    let replaced = {
        let Ok(mut slot) = CLAUDE_PENDING_DESKTOP_LOGIN.lock() else {
            cleanup_cancelled(pending);
            return Err("Claude 登录状态不可用，请重新开始".to_string());
        };
        persist_pending(Some(&pending));
        slot.replace(pending)
    };
    if let Some(previous) = replaced {
        cleanup_cancelled(previous);
    }
    Ok(response)
}

pub fn complete_desktop_login(
    login_id: &str,
    account_name: Option<&str>,
) -> Result<ClaudeAccount, String> {
    let pending = get_pending_desktop_login_for(login_id)?;
    let export = wait_for_desktop_auth_export_logged_in(&pending.user_data_dir)?;
    // 等待期间用户可能已取消，先核对会话再导入快照。
    get_pending_desktop_login_for(login_id)?;
    stop_desktop_login_helper(
        pending.helper.as_ref(),
        pending.helper_pid,
        &pending.user_data_dir,
    );
    rewrite_desktop_cookies_with_exported_plaintext(&pending.user_data_dir, &export)?;
    let account =
        import_desktop_profile_snapshot(&pending.user_data_dir, account_name, "platform_login")?;
    discard_pending(Some(login_id));
    let _ = remove_path_if_exists(&pending.user_data_dir);
    Ok(account)
}

pub fn cancel_desktop_login(login_id: Option<&str>) -> Result<(), String> {
    let expected = login_id.and_then(|value| normalize_non_empty(Some(value)));
    hydrate_pending_desktop_login_if_missing();
    if let Some(state) = discard_pending(expected.as_deref()) {
        cleanup_cancelled(state);
    }
    Ok(())
}

pub fn open_desktop_verification_window(account_id: &str) -> Result<(), String> {
    let account = load_account(account_id).ok_or_else(|| "Claude 账号不存在".to_string())?;
    if account.auth_mode != ClaudeAuthMode::DesktopOAuth {
        return Err("只有 Claude 登录账号需要打开验证窗口。".to_string());
    }
    let profile_dir = account
        .desktop_profile_dir
        .as_deref()
        .and_then(|value| normalize_non_empty(Some(value)))
        .map(PathBuf::from)
        .ok_or_else(|| "Claude 账号缺少 profile 快照".to_string())?;
    ensure_desktop_verification_profile(&profile_dir)?;
    let status_file = profile_dir.join("claude_desktop_verification_status.json");
    let export_file = desktop_auth_export_path(&profile_dir);
    let _ = remove_path_if_exists(&status_file);
    let helper =
        launch_interactive_helper(&profile_dir, &status_file, &export_file, "verify", None)?;
    logger::log_info(&format!(
        "[Claude Auth] verification helper 已启动: account_id={}, pid={}",
        account_id,
        helper.lock().map_err(|e| e.to_string())?.id()
    ));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pending() -> PendingClaudeDesktopLoginState {
        serde_json::from_value(serde_json::json!({
            "login_id": "new", "user_data_dir": "temp", "expires_at": 42, "cancelled": false
        }))
        .unwrap()
    }

    #[test]
    fn claude_late_cancel_cannot_clear_a_new_desktop_login() {
        let mut slot = Some(pending());
        assert!(take_matching(&mut slot, Some("old")).is_none());
        assert_eq!(
            take_matching(&mut slot, Some("new")).unwrap().login_id,
            "new"
        );
        assert!(take_matching(&mut slot, None).is_none());
        slot = Some(pending());
        assert!(take_matching(&mut slot, None).is_some());
    }

    #[test]
    fn claude_desktop_recovery_respects_expiry_and_cancellation() {
        let mut state = pending();
        assert!(state.recoverable_at(42));
        assert!(!state.recoverable_at(43));
        state.cancelled = true;
        assert!(!state.recoverable_at(41));
        assert!(serde_json::to_value(&state)
            .unwrap()
            .get("helper")
            .is_none());
    }
}
