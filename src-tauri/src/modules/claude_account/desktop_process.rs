//! Desktop 客户端启停与登录助手生命周期。登录状态、账号资料和写入由调用方负责。
#[cfg(any(target_os = "macos", target_os = "windows"))]
use super::get_default_claude_desktop_user_data_dir;
#[cfg(target_os = "windows")]
use super::wait_for_desktop_profile_release;
#[cfg(target_os = "macos")]
use super::CLAUDE_DESKTOP_BUNDLE_ID_MACOS;
use super::{
    desktop_probe_process, emit_desktop_login_progress, find_desktop_auth_helper_script,
    find_electron_executable_for_desktop_auth, ClaudeDesktopLoginProgressContext,
};
use crate::modules::logger;
use std::{fs, path::Path, sync::Mutex, time::Duration};

#[cfg(target_os = "windows")]
fn electron_cli_path_arg(path: &Path) -> String {
    let value = path.display().to_string();
    value
        .strip_prefix(r"\\?\UNC\")
        .map(|rest| format!(r"\\{}", rest))
        .or_else(|| value.strip_prefix(r"\\?\").map(|rest| rest.to_string()))
        .unwrap_or(value)
}

#[cfg(not(target_os = "windows"))]
fn electron_cli_path_arg(path: &Path) -> String {
    path.display().to_string()
}

pub(super) type DesktopLoginHelper = std::sync::Arc<Mutex<std::process::Child>>;

// Interactive helpers may exit without a cancel callback (for example, the
// verification window is closed). Reap them without blocking a runtime worker.
fn watch_desktop_login_helper(helper: desktop_probe_process::Helper) -> DesktopLoginHelper {
    let child = std::sync::Arc::new(Mutex::new(helper.child));
    let watched = child.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let mut child = match watched.try_lock() {
                Ok(child) => child,
                Err(std::sync::TryLockError::WouldBlock) => continue,
                Err(std::sync::TryLockError::Poisoned(_)) => break,
            };
            match child.try_wait() {
                Ok(None) => continue,
                Ok(Some(_)) => break,
                Err(error) => {
                    logger::log_warn(&format!("[Claude Auth] helper wait failed: {error}"));
                    break;
                }
            }
        }
    });
    child
}

fn desktop_login_helper_owns_profile(args: &[std::ffi::OsString], profile: &Path) -> bool {
    let filter = |path: &std::ffi::OsStr| {
        Path::new(path).file_name() == Some(std::ffi::OsStr::new("claude-desktop-auth-helper.cjs"))
    };
    if !args.iter().skip(1).any(|arg| filter(arg)) {
        return false;
    }
    let profile = crate::modules::instance_storage_cleanup::path_key(profile);
    args.windows(2).any(|pair| {
        pair[0] == "--user-data-dir"
            && crate::modules::instance_storage_cleanup::path_key(Path::new(&pair[1])) == profile
    })
}

#[cfg(test)]
#[test]
fn desktop_probe_restored_login_pid_requires_the_exact_helper_and_profile() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("login profile");
    let mut args = vec![
        "electron".into(),
        "claude-desktop-auth-helper.cjs".into(),
        "--user-data-dir".into(),
        path.as_os_str().to_owned(),
    ];
    assert!(desktop_login_helper_owns_profile(&args, &path));
    assert!(!desktop_login_helper_owns_profile(
        &args,
        &path.with_extension("other")
    ));
    args[1] = "another-app.js".into();
    assert!(!desktop_login_helper_owns_profile(&args, &path));
}

pub(super) fn launch_interactive_helper(
    user_data_dir: &Path,
    status_file: &Path,
    export_file: &Path,
    mode: &str,
    progress: Option<&ClaudeDesktopLoginProgressContext>,
) -> Result<DesktopLoginHelper, String> {
    launch_platform_desktop_auth_helper_with_args_and_progress(
        user_data_dir,
        status_file,
        export_file,
        mode,
        &[],
        progress,
    )
    .map(watch_desktop_login_helper)
}

pub(super) fn launch_platform_desktop_auth_helper_with_args_and_progress(
    user_data_dir: &Path,
    status_file: &Path,
    export_file: &Path,
    mode: &str,
    extra_args: &[(&str, &Path)],
    progress: Option<&ClaudeDesktopLoginProgressContext>,
) -> Result<desktop_probe_process::Helper, String> {
    emit_desktop_login_progress(progress, "resolve-runtime", Some(2.0), None, None);
    let helper_script = find_desktop_auth_helper_script()?;
    let electron = find_electron_executable_for_desktop_auth(progress)?;
    let helper_script_arg = electron_cli_path_arg(&helper_script);
    let stdout_log = user_data_dir.join("claude_desktop_auth_helper.stdout.log");
    let stderr_log = user_data_dir.join("claude_desktop_auth_helper.stderr.log");
    let mut command = std::process::Command::new(electron);
    logger::log_info(&format!(
        "[Claude Auth] 启动 helper: script={}, mode={}, user_data_dir={}, status_file={}, export_file={}",
        helper_script_arg,
        mode,
        user_data_dir.display(),
        status_file.display(),
        export_file.display()
    ));
    command
        .arg(&helper_script_arg)
        .arg("--user-data-dir")
        .arg(user_data_dir)
        .arg("--status-file")
        .arg(status_file)
        .arg("--export-file")
        .arg(export_file)
        .arg("--mode")
        .arg(mode)
        .arg("--probe-timeout-ms")
        .arg("15000")
        .env("ELECTRON_DISABLE_SECURITY_WARNINGS", "true")
        .stdin(std::process::Stdio::null())
        .stdout(
            fs::File::create(&stdout_log)
                .map(std::process::Stdio::from)
                .unwrap_or_else(|_| std::process::Stdio::null()),
        )
        .stderr(
            fs::File::create(&stderr_log)
                .map(std::process::Stdio::from)
                .unwrap_or_else(|_| std::process::Stdio::null()),
        );
    for (name, path) in extra_args {
        command.arg(name).arg(path);
    }
    emit_desktop_login_progress(progress, "launch", Some(92.0), None, None);
    command
        .arg("--url")
        .arg(if mode == "cookie_probe" || mode == "verify" {
            "https://claude.ai/settings/usage"
        } else {
            "https://claude.ai/"
        });
    let is_probe = matches!(mode, "cookie_probe" | "probe");
    let mut child = desktop_probe_process::Helper::spawn(&mut command, is_probe)
        .map_err(|e| format!("启动 Claude 授权窗口失败: {}", e))?;
    let child_id = child.child.id();
    if !is_probe {
        check_desktop_auth_helper_started(&mut child.child, user_data_dir)?;
    }
    logger::log_info(&format!(
        "[Claude Auth] helper 已启动: pid={}, stdout={}, stderr={}",
        child_id,
        stdout_log.display(),
        stderr_log.display()
    ));
    emit_desktop_login_progress(progress, "ready", Some(100.0), None, None);
    Ok(child)
}

fn check_desktop_auth_helper_started(
    child: &mut std::process::Child,
    user_data_dir: &Path,
) -> Result<(), String> {
    std::thread::sleep(Duration::from_millis(300));
    if let Some(status) = child
        .try_wait()
        .map_err(|e| format!("检查 Claude 授权窗口进程失败: {}", e))?
    {
        let detail = ["stderr", "stdout"]
            .into_iter()
            .filter_map(|stream| {
                let mut file = fs::File::open(
                    user_data_dir.join(format!("claude_desktop_auth_helper.{stream}.log")),
                )
                .ok()?;
                let len = file.metadata().ok()?.len();
                let (text, _) =
                    logger::read_log_tail_lines(&mut file, len, 12, len.saturating_sub(4096))
                        .ok()?;
                let trimmed = text.trim();
                (!trimmed.is_empty()).then(|| trimmed.to_owned())
            })
            .collect::<Vec<_>>()
            .join("\n");
        return Err(format!(
            "Claude 授权窗口启动后立即退出: {}{}",
            status,
            if detail.is_empty() {
                "".to_string()
            } else {
                format!("；日志: {}", detail)
            }
        ));
    }
    Ok(())
}

fn terminate_desktop_auth_helper(pid: u32) {
    #[cfg(unix)]
    if let Ok(pid) = libc::pid_t::try_from(pid) {
        if pid > 0 {
            // Only the tracked helper, never the parent process group.
            unsafe { libc::kill(pid, libc::SIGTERM) };
        }
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut command = std::process::Command::new("taskkill");
        command
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(0x08000000);
        if let Err(error) = crate::modules::process_timeout::output_with_timeout(
            &mut command,
            Duration::from_secs(1),
        ) {
            logger::log_warn(&format!("[Claude Auth] helper stop failed: {error}"));
        }
    }
}

#[cfg(target_os = "macos")]
fn collect_claude_desktop_main_pids() -> Result<Vec<u32>, String> {
    use crate::modules::process::macos_process_executable;
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

    let output = std::process::Command::new("ps")
        .args(["-axo", "pid="])
        .output()
        .map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(format!("ps: {}", output.status));
    }
    let candidates: Vec<_> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.trim().parse::<u32>().ok())
        .filter(|pid| {
            macos_process_executable(*pid).is_some_and(|exe| {
                exe.to_ascii_lowercase()
                    .ends_with(".app/contents/macos/claude")
            })
        })
        .map(Pid::from_u32)
        .collect();
    if candidates.is_empty() {
        return Ok(Vec::new());
    }

    let default_dir = get_default_claude_desktop_user_data_dir()?;
    let default_dir = std::fs::canonicalize(&default_dir).unwrap_or(default_dir);
    let mut system = System::new();
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&candidates),
        true,
        ProcessRefreshKind::nothing().with_cmd(UpdateKind::Always),
    );

    let mut pids = Vec::new();
    for pid in candidates {
        let Some(process) = system.process(pid) else {
            continue;
        };
        let cmd = process.cmd();
        if cmd.is_empty() {
            return Err(format!("[Claude] unable to read arguments for PID {pid}"));
        }
        let mut args = cmd.iter().skip(1).map(|arg| arg.to_string_lossy());
        let mut profile = None;
        let mut helper = false;
        while let Some(arg) = args.next() {
            match arg.as_ref() {
                "--" => break,
                "--type" => helper = true,
                "--user-data-dir" => profile = args.next().map(|dir| dir.into_owned()),
                _ if arg.starts_with("--type=") => helper = true,
                _ => {
                    if let Some(dir) = arg.strip_prefix("--user-data-dir=") {
                        profile = Some(dir.to_owned());
                    }
                }
            }
        }
        if helper {
            continue;
        }
        if let Some(dir) = profile.filter(|dir| !dir.is_empty()) {
            let dir = std::path::PathBuf::from(dir);
            if std::fs::canonicalize(&dir).unwrap_or(dir) != default_dir {
                continue;
            }
        }
        pids.push(pid.as_u32());
    }
    Ok(pids)
}

#[cfg(target_os = "windows")]
fn is_claude_desktop_running() -> bool {
    crate::modules::claude_instance::resolve_claude_pid(None, None).is_some()
}

#[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
fn is_claude_desktop_running() -> bool {
    std::process::Command::new("pgrep")
        .args(["-x", "claude"])
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

#[cfg(target_os = "macos")]
pub(super) fn quit_claude_desktop_for_profile_write() -> Result<(), String> {
    let pids = collect_claude_desktop_main_pids()?;
    if pids.is_empty() {
        return Ok(());
    }
    logger::log_info("[Claude] closing Claude before profile write");
    for pid in pids {
        if !crate::modules::process::request_desktop_graceful_close(pid, "Claude") {
            let _ = std::process::Command::new("kill")
                .args(["-TERM", &pid.to_string()])
                .output();
        }
    }
    for _ in 0..40 {
        if collect_claude_desktop_main_pids()?.is_empty() {
            std::thread::sleep(std::time::Duration::from_millis(300));
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }

    for pid in collect_claude_desktop_main_pids()? {
        let _ = crate::modules::process::close_pid(pid, 8);
    }
    let remaining_pids = collect_claude_desktop_main_pids()?;
    if !remaining_pids.is_empty() {
        logger::log_warn(&format!(
            "[Claude] force killing default main processes before profile write: {}",
            crate::modules::process::summarize_pid_list_for_log(&remaining_pids)
        ));
        for pid in remaining_pids {
            let _ = std::process::Command::new("kill")
                .args(["-9", &pid.to_string()])
                .output();
        }
    }
    for _ in 0..20 {
        if collect_claude_desktop_main_pids()?.is_empty() {
            std::thread::sleep(std::time::Duration::from_millis(500));
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }

    Err("Claude 仍在运行，无法安全写入登录态。请先退出 Claude 后重试。".to_string())
}

#[cfg(target_os = "windows")]
pub(super) fn quit_claude_desktop_for_profile_write() -> Result<(), String> {
    let target_dir = get_default_claude_desktop_user_data_dir()?;
    let target_dir_arg = target_dir.to_string_lossy().to_string();
    logger::log_info("[Claude] closing configured Claude Desktop before profile write");
    crate::modules::claude_instance::close_claude(&[target_dir_arg], 8)?;

    // 进程名单会过滤 Electron 子进程（持有 Network\Cookies 的正是它们），所以这里不能只信
    // is_claude_desktop_running()，必须由登录态文件本身确认已经释放。
    if wait_for_desktop_profile_release(&target_dir, 12, 250) && !is_claude_desktop_running() {
        std::thread::sleep(std::time::Duration::from_millis(300));
        return Ok(());
    }

    // Store / MSIX 版路径容易漏判，按包路径结束仍占用的 claude.exe 后再复检。
    logger::log_warn("[Claude] 登录态文件仍被占用，按 Store 包路径结束 Claude Desktop 进程后重试");
    match crate::modules::claude_instance::force_close_windows_claude_desktop_processes(8) {
        Ok(count) => logger::log_info(&format!(
            "[Claude] 已结束 Store 版 Claude Desktop 进程: count={}",
            count
        )),
        Err(error) => logger::log_warn(&format!(
            "[Claude] 结束 Store 版 Claude Desktop 进程失败: {}",
            error
        )),
    }
    if wait_for_desktop_profile_release(&target_dir, 16, 250) && !is_claude_desktop_running() {
        std::thread::sleep(std::time::Duration::from_millis(300));
        return Ok(());
    }

    Err("Claude 仍在运行或登录态文件被占用，无法安全写入登录态。请完全退出 Claude Desktop（含托盘与后台进程）后重试。".to_string())
}

#[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
pub(super) fn quit_claude_desktop_for_profile_write() -> Result<(), String> {
    if !is_claude_desktop_running() {
        return Ok(());
    }
    Err("Claude 仍在运行，无法安全写入登录态。请先退出 Claude 后重试。".to_string())
}

#[cfg(target_os = "macos")]
pub(super) fn launch_default_claude_desktop() -> Result<(), String> {
    // 默认客户端按 bundle ID 交给 LaunchServices；open 启动成功仍可能找不到应用。
    let output = crate::modules::process_timeout::output_with_timeout(
        std::process::Command::new("open").args(["-b", CLAUDE_DESKTOP_BUNDLE_ID_MACOS]),
        Duration::from_secs(10),
    )
    .map_err(|error| format!("Failed to launch Claude Desktop: {error}"))?;
    check_claude_open_result(output)
}

#[cfg(any(target_os = "macos", all(test, unix)))]
pub(super) fn check_claude_open_result(output: std::process::Output) -> Result<(), String> {
    if output.status.success() {
        return Ok(());
    }
    let reason = String::from_utf8_lossy(&output.stderr);
    Err(format!(
        "Failed to launch Claude Desktop ({}): {}",
        output.status,
        reason.trim()
    ))
}

#[cfg(any(target_os = "windows", target_os = "linux"))]
pub(super) fn launch_default_claude_desktop() -> Result<(), String> {
    let pid = crate::modules::claude_instance::start_claude_default_with_args_with_new_window(
        &[],
        false,
    )?;
    logger::log_info(&format!(
        "[Claude] launched configured Claude Desktop pid={}",
        pid
    ));
    Ok(())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub(super) fn launch_default_claude_desktop() -> Result<(), String> {
    Err("APP_PATH_NOT_FOUND:claude".to_string())
}

pub(super) fn stop_desktop_login_helper(
    helper: Option<&DesktopLoginHelper>,
    saved_pid: Option<u32>,
    profile: &Path,
) {
    if let Some(helper) = helper {
        // Hold the handle until signalling so reaping cannot race with PID reuse.
        let Ok(mut child) = helper.lock() else { return };
        if matches!(child.try_wait(), Ok(None)) {
            terminate_desktop_auth_helper(child.id());
        }
    } else if let Some(pid) = saved_pid {
        // 恢复登录时 PID 可能已被系统复用，必须同时核对助手脚本和登录目录。
        let mut system = sysinfo::System::new();
        let handle = sysinfo::Pid::from_u32(pid);
        system.refresh_processes_specifics(
            sysinfo::ProcessesToUpdate::Some(&[handle]),
            true,
            sysinfo::ProcessRefreshKind::nothing().with_cmd(sysinfo::UpdateKind::Always),
        );
        if system
            .process(handle)
            .is_some_and(|process| desktop_login_helper_owns_profile(process.cmd(), profile))
        {
            terminate_desktop_auth_helper(pid);
        }
    }
}

#[cfg(all(test, windows))]
#[test]
fn claude_desktop_electron_paths_keep_their_target() {
    for (raw, expected) in [
        (r"\\?\C:\User Data\Test", r"C:\User Data\Test"),
        (r"\\?\UNC\server\share\Login", r"\\server\share\Login"),
        (r"C:\Test", r"C:\Test"),
    ] {
        assert_eq!(electron_cli_path_arg(Path::new(raw)), expected);
    }
}
