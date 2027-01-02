// Process 模块：Codex process discovery, startup and port-process management。
// 通过 include! 保持原 modules::process 作用域和平台分支行为。

/// The launch transaction supplies the same home it used to write credentials/config.
/// This does not turn the default instance into a managed multi-instance profile.
pub fn start_codex_default_prepared_with_egress(
    extra_args: &[String],
    prepared_home: &Path,
    fast_after_close: bool,
    launch_proxy: &CodexLaunchProxy,
) -> Result<u32, String> {
    start_codex_default_internal(
        extra_args,
        fast_after_close,
        launch_proxy,
        Some(prepared_home),
    )
}

fn build_codex_app_launch_args(extra_args: &[String]) -> Vec<String> {
    extra_args
        .iter()
        .map(|arg| arg.trim())
        .filter(|arg| !arg.is_empty())
        .map(str::to_string)
        .collect()
}

#[cfg(not(windows))]
fn build_codex_default_launch_args(extra_args: &[String]) -> Vec<String> {
    #[cfg(target_os = "windows")]
    {
        build_codex_windows_profile_args(extra_args, None)
    }
    #[cfg(not(target_os = "windows"))]
    {
        build_codex_app_launch_args(extra_args)
    }
}

#[cfg(target_os = "windows")]
fn prepare_codex_windows_default_command(
    cmd: &mut Command,
    extra_args: &[String],
    codex_home: Option<&str>,
    desktop_cli: Option<&Path>,
) {
    match codex_home {
        Some(home) => {
            cmd.env("CODEX_HOME", home);
        }
        None => {
            cmd.env_remove("CODEX_HOME");
        }
    }
    codex_desktop_cli::apply(cmd, desktop_cli);
    cmd.env_remove("CODEX_ELECTRON_USER_DATA_PATH")
        .args(build_codex_windows_profile_args(extra_args, None));
}

#[cfg(target_os = "windows")]
fn codex_default_home_env_override(home: &Path, standard_home: Option<&Path>) -> Option<String> {
    let home = home.to_string_lossy();
    let normalized = |path: &str| {
        normalize_windows_user_facing_path(path)
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase()
    };
    if standard_home
        .is_some_and(|standard| normalized(&home) == normalized(&standard.to_string_lossy()))
    {
        None
    } else {
        Some(home.into_owned())
    }
}

#[cfg(target_os = "windows")]
fn resolve_codex_default_launch_home(prepared_home: Option<&Path>) -> Result<PathBuf, String> {
    let home = prepared_home
        .map(Path::to_path_buf)
        .unwrap_or_else(crate::modules::codex_account::get_codex_home);
    if home.is_absolute() {
        Ok(home)
    } else {
        // Package activation can change the child working directory.
        std::env::current_dir()
            .map(|cwd| cwd.join(home))
            .map_err(|error| format!("Resolve Codex home: {error}"))
    }
}

#[cfg(target_os = "windows")]
fn is_codex_windows_default_process_dir(
    dir: Option<&str>,
    default_app_dirs: &HashSet<String>,
) -> bool {
    match dir {
        None => true,
        Some(value) => {
            let normalized = normalize_path_for_compare(value);
            !normalized.is_empty() && default_app_dirs.contains(&normalized)
        }
    }
}

#[cfg(target_os = "windows")]
fn filter_codex_windows_default_process_entries(
    entries: &[(u32, Option<String>)],
    default_app_dirs: &HashSet<String>,
) -> Vec<(u32, Option<String>)> {
    entries
        .iter()
        .filter(|(_, dir)| is_codex_windows_default_process_dir(dir.as_deref(), default_app_dirs))
        .cloned()
        .collect()
}

#[cfg(target_os = "windows")]
fn collect_codex_windows_default_process_entries(
    expected_exe_path: &str,
    default_app_dirs: &HashSet<String>,
    fast: bool,
) -> Vec<(u32, Option<String>)> {
    let entries = if fast {
        collect_codex_main_process_entries_from_sysinfo_fast(expected_exe_path)
    } else {
        collect_codex_process_entries_complete()
    };
    filter_codex_windows_default_process_entries(&entries, default_app_dirs)
}

#[cfg(target_os = "windows")]
fn next_codex_default_start_candidate(
    current_default_pids: &[u32],
    before_default_pids: &HashSet<u32>,
    previous_pid: Option<u32>,
    previous_streak: usize,
) -> (Option<u32>, usize) {
    if current_default_pids
        .iter()
        .any(|pid| before_default_pids.contains(pid))
    {
        return (None, 0);
    }
    let candidate = pick_preferred_pid(
        current_default_pids
            .iter()
            .copied()
            .filter(|pid| !before_default_pids.contains(pid))
            .collect(),
    );
    match (candidate, previous_pid) {
        (Some(pid), Some(previous)) if pid == previous => {
            (Some(pid), previous_streak.saturating_add(1))
        }
        (Some(pid), _) => (Some(pid), 1),
        (None, _) => (None, 0),
    }
}

#[cfg(target_os = "windows")]
fn wait_for_codex_default_start_pid(
    expected_exe_path: &str,
    before_default_pids: &HashSet<u32>,
    default_app_dirs: &HashSet<String>,
    launch_not_before_epoch_secs: u64,
    timeout: Duration,
    receipt_pid: Option<u32>,
    package_family: Option<&str>,
) -> Option<u32> {
    let started = Instant::now();
    let mut stable_pid = None;
    let mut stable_count = 0usize;
    let mut first_candidate_seen = false;

    while started.elapsed() < timeout {
        // Include child-inherited profile identities. A fast main-only scan can
        // mistake a managed process for the default while it is still starting.
        let (entries, _) = collect_codex_process_snapshot_from_sysinfo(expected_exe_path);
        let fast_entries = filter_codex_windows_default_process_entries(&entries, default_app_dirs);
        let receipt_candidate = codex_receipt_candidate(receipt_pid, before_default_pids, |pid| {
            verify_codex_launch_receipt_pid(pid, expected_exe_path, package_family)
        });
        let fast_pids = fast_entries
            .iter()
            .map(|(pid, _)| *pid)
            .collect::<Vec<u32>>();
        let candidate_pids = receipt_candidate.map(|pid| vec![pid]).unwrap_or(fast_pids);
        let (candidate, streak) = next_codex_default_start_candidate(
            &candidate_pids,
            before_default_pids,
            stable_pid,
            stable_count,
        );
        stable_pid = candidate;
        stable_count = streak;
        if candidate.is_some() && !first_candidate_seen {
            first_candidate_seen = true;
            crate::modules::logger::log_info(&format!(
                "[Codex Start] first default process elapsed_ms={}",
                started.elapsed().as_millis()
            ));
        }

        if stable_count >= 3 {
            let old_pids_still_running = before_default_pids
                .iter()
                .copied()
                .filter(|pid| is_pid_running(*pid))
                .collect::<Vec<u32>>();
            let full_pids = fast_entries
                .iter()
                .map(|(pid, _)| *pid)
                .collect::<HashSet<u32>>();
            if let Some(pid) = stable_pid {
                let started_after_launch =
                    codex_process_started_at_or_after(pid, launch_not_before_epoch_secs)
                        .unwrap_or(false);
                let matches_launch = receipt_candidate == Some(pid)
                    || (full_pids.contains(&pid)
                        && package_family.is_none_or(|family| {
                            verify_codex_process_package(pid, family).is_ok()
                        }));
                if matches_launch && old_pids_still_running.is_empty() && started_after_launch {
                    crate::modules::logger::log_info(&format!(
                        "[Codex Start] 已确认新的默认 ChatGPT 主进程 pid={}, stable_probes={}, elapsed_ms={}",
                        pid,
                        stable_count,
                        started.elapsed().as_millis()
                    ));
                    return Some(pid);
                }
            }
            stable_pid = None;
            stable_count = 0;
        }
        thread::sleep(Duration::from_millis(150));
    }

    let old_pids_still_running = before_default_pids
        .iter()
        .copied()
        .filter(|pid| is_pid_running(*pid))
        .collect::<Vec<u32>>();
    crate::modules::logger::log_warn(&format!(
        "[Codex Start] {}s 内未确认稳定新默认实例: old_pids={}, last_candidate={:?}",
        timeout.as_secs(),
        summarize_pid_list_for_log(&old_pids_still_running),
        stable_pid
    ));
    None
}

fn start_codex_default_internal(
    extra_args: &[String],
    fast_after_close: bool,
    launch_proxy: &CodexLaunchProxy,
    prepared_home: Option<&Path>,
) -> Result<u32, String> {
    #[cfg(not(target_os = "windows"))]
    let _ = (fast_after_close, prepared_home);

    #[cfg(target_os = "macos")]
    {
        let app_root = resolve_codex_launch_path()
            .ok()
            .and_then(|p| resolve_macos_app_root_from_launch_path(&p))
            .or_else(|| resolve_macos_app_root_from_config("codex"));
        let app_root = app_root.ok_or_else(|| app_path_missing_error("codex"))?;

        let args = build_codex_default_launch_args(extra_args);

        // 使用 open -n -a 启动默认实例，避免复用已运行的其他 Codex 实例。
        let open_pid = spawn_open_app_with_options_and_env_and_egress(
            &app_root,
            &args,
            true,
            &[],
            Some(launch_proxy),
        )
        .map_err(|e| format!("启动 Codex 失败: {}", e))?;
        crate::modules::logger::log_info("Codex 默认实例启动命令已发送（open -n -a）");
        let probe_started = Instant::now();
        let timeout = Duration::from_secs(6);
        while probe_started.elapsed() < timeout {
            if let Some(resolved_pid) = resolve_codex_pid(None, None) {
                return Ok(resolved_pid);
            }
            thread::sleep(Duration::from_millis(200));
        }
        crate::modules::logger::log_warn(&format!(
            "[Codex Start] 启动后 6s 内未匹配到默认实例真实 PID，open launcher pid={} 不会写入实例状态",
            open_pid
        ));
        return Err(format!(
            "Codex 默认实例启动超时，未找到真实主进程（open launcher pid={}）",
            open_pid
        ));
    }

    #[cfg(target_os = "windows")]
    {
        return start_windows_codex_default(
            extra_args,
            fast_after_close,
            launch_proxy,
            prepared_home,
        );
    }

    #[cfg(target_os = "linux")]
    {
        let launch_path = resolve_codex_launch_path()?;
        let mut command = Command::new(&launch_path);
        apply_effective_proxy_env_to_command(&mut command, launch_proxy);
        sanitize_linux_gui_launch_env(&mut command);
        for arg in build_codex_default_launch_args(extra_args) {
            command.arg(arg);
        }
        if should_detach_child() {
            command
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null());
        }
        let spawned_pid = spawn_detached_unix(&mut command)
            .map_err(|error| format!("启动 Codex 失败: {}", error))?;
        let probe_started = Instant::now();
        while probe_started.elapsed() < Duration::from_secs(10) {
            if let Some(pid) = resolve_codex_pid(None, None) {
                return Ok(pid);
            }
            thread::sleep(Duration::from_millis(200));
        }
        if is_pid_running(spawned_pid) {
            return Ok(spawned_pid);
        }
        return Err("Codex Linux 默认实例启动超时，未找到真实主进程".to_string());
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = extra_args;
        let _ = launch_proxy;
        Err("当前系统不支持 Codex 桌面应用启动".to_string())
    }
}

#[cfg(target_os = "windows")]
fn close_windows_codex_default_pids(pids: &[u32], timeout_secs: u64) -> Result<(), String> {
    let mut targets = pids
        .iter()
        .copied()
        .filter(|pid| *pid != 0 && is_pid_running(*pid))
        .collect::<Vec<u32>>();
    targets.sort();
    targets.dedup();
    if targets.is_empty() {
        return Ok(());
    }

    crate::modules::logger::log_info(&format!(
        "[Codex Close] 准备关闭默认 ChatGPT 主进程: {}",
        summarize_pid_list_for_log(&targets)
    ));
    let graceful_pids = targets
        .iter()
        .copied()
        .filter(|pid| request_codex_graceful_close(*pid))
        .collect::<Vec<u32>>();
    if graceful_pids.is_empty() {
        crate::modules::logger::log_warn(
            "[Codex Close] graceful taskkill failed for all default targets, force close directly",
        );
    } else if wait_pids_exit(&graceful_pids, timeout_secs.min(8).max(1)) {
        let remaining = collect_running_pids(&targets);
        if remaining.is_empty() {
            crate::modules::logger::log_info(&format!(
                "[Codex Close] 默认 ChatGPT 已正常退出: {}",
                summarize_pid_list_for_log(&targets)
            ));
            return Ok(());
        }
    }

    let remaining = collect_running_pids(&targets);
    if !remaining.is_empty() {
        crate::modules::logger::log_warn(&format!(
            "[Codex Close] 默认 ChatGPT 正常退出未完成，强制关闭: {}",
            summarize_pid_list_for_log(&remaining)
        ));
        close_windows_codex_main_pids(&remaining, timeout_secs)?;
    }
    let still_running = collect_running_pids(&targets);
    if !still_running.is_empty() {
        return Err(crate::modules::windows_operation::format_error(
            "stop_process",
            "无法关闭默认 ChatGPT 实例",
            "目标进程在等待超时后仍在运行",
            None,
            &still_running,
            true,
            true,
            true,
        ));
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn codex_windows_last_pid_is_stale(pid: u32) -> bool {
    // last_pid 是历史提示，不是进程身份；Windows 可以把退出后的 PID 分配给其他程序。
    // 在探测未命中后重新读取该 PID，同时覆盖探测期间退出的竞态。
    let mut system = System::new();
    system.refresh_processes_specifics(
        sysinfo::ProcessesToUpdate::Some(&[Pid::from_u32(pid)]),
        true,
        ProcessRefreshKind::nothing().with_exe(UpdateKind::OnlyIfNotSet),
    );
    let process = system.process(Pid::from_u32(pid));
    let name = process.map(|process| process.name().to_string_lossy());
    let exe = process
        .and_then(|process| process.exe())
        .map(|path| path.to_string_lossy());
    let stale =
        codex_windows_process_snapshot_is_stale(name.as_deref().map(|name| (name, exe.as_deref())));
    crate::modules::logger::log_info(&format!(
        "[Codex Close] rechecked last_pid={}, process_name={:?}, exe={:?}, stale={}",
        pid, name, exe, stale
    ));
    stale
}

/// 仅放行明确已退出或不属于 ChatGPT 的旧 PID；路径/命令行不可读不等于进程已退出。
#[cfg(target_os = "windows")]
fn codex_windows_process_snapshot_is_stale(process: Option<(&str, Option<&str>)>) -> bool {
    let Some((name, exe)) = process else {
        return true;
    };
    let identity = exe
        .filter(|path| !path.trim().is_empty())
        .and_then(|path| path.rsplit(['\\', '/']).next())
        .unwrap_or(name)
        .trim();
    !identity.is_empty() && !identity.eq_ignore_ascii_case("chatgpt.exe")
}

#[cfg(target_os = "windows")]
fn codex_default_windows_close_targets(
    launch_path: &Path,
) -> Result<(Vec<u32>, HashSet<String>), String> {
    let launch_path_text = launch_path.to_string_lossy().to_string();
    let default_home = crate::modules::codex_account::get_codex_home()
        .to_string_lossy()
        .to_string();
    let default_app_dirs = get_default_codex_windows_app_user_data_dirs(default_home.as_str());
    let last_pid = crate::modules::codex_instance::load_default_settings()
        .ok()
        .and_then(|settings| settings.last_pid);

    // An absent default instance is a normal state, not a reason to repeat a
    // full process probe three times. Retain the last-PID ownership guard below.
    let all_entries = try_collect_codex_process_entries_complete()?;
    let default_entries =
        filter_codex_windows_default_process_entries(&all_entries, &default_app_dirs);

    let mut pids = default_entries
        .iter()
        .map(|(pid, _)| *pid)
        .collect::<Vec<u32>>();
    if pids.is_empty() {
        if let Some(pid) = last_pid.filter(|pid| *pid != 0 && is_pid_running(*pid)) {
            let fast_entries =
                collect_codex_main_process_entries_from_sysinfo_fast(launch_path_text.as_str());
            match fast_entries.iter().find(|(candidate, _)| *candidate == pid) {
                Some((_, dir))
                    if is_codex_windows_default_process_dir(dir.as_deref(), &default_app_dirs) =>
                {
                    crate::modules::logger::log_warn(&format!(
                        "[Codex Close] full probe missed default pid={}, recovered from fast probe",
                        pid
                    ));
                    pids.push(pid);
                }
                Some((_, dir)) => {
                    crate::modules::logger::log_info(&format!(
                        "[Codex Close] last_pid={} belongs to a managed instance (dir={:?}), skip default close",
                        pid, dir
                    ));
                }
                None if codex_windows_last_pid_is_stale(pid) => {
                    crate::modules::logger::log_info(&format!(
                        "[Codex Close] ignoring stale last_pid={}, no default ChatGPT process found",
                        pid
                    ));
                }
                None => {
                    return Err(format!(
                        "无法确认默认 ChatGPT 实例 PID {} 的归属；为避免关闭多开实例，已停止切号",
                        pid
                    ));
                }
            }
        }
    }

    pids.sort();
    pids.dedup();
    if pids.is_empty() {
        if all_entries.is_empty() {
            crate::modules::logger::log_info("默认 ChatGPT 未在运行，无需关闭");
        } else {
            crate::modules::logger::log_info(
                "未发现默认 ChatGPT 主进程，仅检测到受管实例；无需关闭默认实例",
            );
        }
    }

    Ok((pids, default_app_dirs))
}

#[cfg(target_os = "windows")]
fn close_codex_default_windows(timeout_secs: u64) -> Result<(), String> {
    let Some(launch_path) = codex_close_path_or_confirmed_idle(
        resolve_codex_launch_path(),
        confirm_no_codex_windows_runtime,
    )? else {
        return Ok(());
    };
    let (pids, default_app_dirs) = codex_default_windows_close_targets(&launch_path)?;
    if pids.is_empty() {
        return Ok(());
    }

    let app_servers = capture_windows_codex_app_servers(&pids, &launch_path)?;
    crate::modules::logger::log_info(&format!(
        "[Codex Close] captured Windows app-server count={}",
        app_servers.len()
    ));
    close_windows_codex_default_pids(&pids, timeout_secs)?;
    close_captured_windows_codex_app_servers(&app_servers, timeout_secs)?;

    let mut remaining = Vec::new();
    for attempt in 0..3 {
        let entries = try_collect_codex_process_entries_complete()?;
        remaining = filter_codex_windows_default_process_entries(&entries, &default_app_dirs)
            .into_iter()
            .map(|(pid, _)| pid)
            .collect();
        if remaining.is_empty() {
            break;
        }
        if attempt < 2 {
            thread::sleep(Duration::from_millis(180));
        }
    }
    if !remaining.is_empty() {
        return Err(crate::modules::windows_operation::format_error(
            "stop_process",
            "默认 ChatGPT 实例仍然存在",
            "关闭后复检仍检测到默认实例进程",
            None,
            &remaining,
            true,
            true,
            true,
        ));
    }

    Ok(())
}

pub fn close_codex_default(timeout_secs: u64) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let default_home = crate::modules::codex_account::get_codex_home()
            .to_string_lossy()
            .to_string();
        return close_codex_instances(&[default_home], timeout_secs);
    }

    #[cfg(target_os = "windows")]
    {
        return close_codex_default_windows(timeout_secs);
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = timeout_secs;
        Err("当前系统不支持 Codex 桌面应用关闭".to_string())
    }
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn request_codex_graceful_close(pid: u32) -> bool {
    request_desktop_graceful_close(pid, "Codex Close")
}

#[cfg(target_os = "windows")]
fn close_windows_codex_main_pids(pids: &[u32], timeout_secs: u64) -> Result<(), String> {
    close_pids_with_signal(pids, timeout_secs, |pid| send_close_signal_with_tree(pid, false))
}

#[cfg(target_os = "linux")]
fn request_codex_graceful_close(pid: u32) -> bool {
    if pid == 0 || !is_pid_running(pid) {
        return true;
    }
    match Command::new("kill")
        .args(["-TERM", &pid.to_string()])
        .output()
    {
        Ok(output) if output.status.success() => true,
        Ok(output) => {
            crate::modules::logger::log_warn(&format!(
                "[Codex Close] Linux SIGTERM failed pid={} status={} stderr={}",
                pid,
                output.status,
                String::from_utf8_lossy(&output.stderr).trim()
            ));
            false
        }
        Err(error) => {
            crate::modules::logger::log_warn(&format!(
                "[Codex Close] Linux SIGTERM error pid={} error={}",
                pid, error
            ));
            false
        }
    }
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn codex_unix_close_targets(target_homes: &HashSet<String>) -> Vec<u32> {
    let default_home = normalize_path_for_compare(
        &crate::modules::codex_account::get_codex_home()
            .to_string_lossy()
            .to_string(),
    );
    let entries = collect_codex_process_entries();
    let mut pids: Vec<u32> = entries
        .iter()
        .filter_map(|(pid, home)| {
            let resolved_home = home
                .as_ref()
                .map(|value| normalize_path_for_compare(value))
                .filter(|value| !value.is_empty())
                .unwrap_or_else(|| default_home.clone());
            if !resolved_home.is_empty() && target_homes.contains(&resolved_home) {
                Some(*pid)
            } else {
                None
            }
        })
        .collect();
    pids.sort();
    pids.dedup();
    pids
}

/// 关闭受管 Codex 实例（按 CODEX_HOME 匹配，包含默认实例目录）
pub fn close_codex_instances(codex_homes: &[String], timeout_secs: u64) -> Result<(), String> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        crate::modules::logger::log_info("正在关闭受管 Codex 实例...");

        let target_homes: HashSet<String> = codex_homes
            .iter()
            .map(|value| normalize_path_for_compare(value))
            .filter(|value| !value.is_empty())
            .collect();
        if target_homes.is_empty() {
            crate::modules::logger::log_info("未提供可关闭的 Codex 实例目录");
            return Ok(());
        }

        let pids = codex_unix_close_targets(&target_homes);
        if pids.is_empty() {
            crate::modules::logger::log_info("受管 Codex 实例未在运行，无需关闭");
            return Ok(());
        }
        // Capture direct stdio app-server descendants before Electron exits. Once the main
        // process is gone they can be re-parented, and an in-flight OAuth refresh could otherwise
        // write the old token tuple after the account switch commits the new credentials.
        let direct_app_server_pids = collect_codex_direct_app_server_pids_for_roots(&pids)?;
        if !direct_app_server_pids.is_empty() {
            crate::modules::logger::log_info(&format!(
                "[Codex Close] captured direct app-server pids={}",
                summarize_pid_list_for_log(&direct_app_server_pids)
            ));
        }

        crate::modules::logger::log_info(&format!(
            "准备关闭 {} 个受管 Codex 主进程...",
            pids.len()
        ));
        let graceful_pids: Vec<u32> = pids
            .iter()
            .copied()
            .filter(|pid| request_codex_graceful_close(*pid))
            .collect();
        if !graceful_pids.is_empty() {
            let graceful_wait_secs = timeout_secs.min(2).max(1);
            if wait_pids_exit(&graceful_pids, graceful_wait_secs) {
                let remaining = collect_running_pids(&pids);
                if remaining.is_empty() {
                    close_captured_codex_direct_app_servers(&direct_app_server_pids, timeout_secs)?;
                    crate::modules::logger::log_info(&format!(
                        "[Codex Close] graceful close finished, targets={}",
                        summarize_pid_list_for_log(&pids)
                    ));
                    return Ok(());
                }
            }
        } else {
            crate::modules::logger::log_warn(
                "[Codex Close] graceful close request failed for all targets, skip grace wait",
            );
        }
        let remaining = collect_running_pids(&pids);
        if !remaining.is_empty() {
            crate::modules::logger::log_warn(&format!(
                "[Codex Close] graceful close incomplete, fallback close_pids for remaining={}",
                summarize_pid_list_for_log(&remaining)
            ));
            if let Err(err) = close_pids(&remaining, timeout_secs) {
                crate::modules::logger::log_warn(&format!(
                    "[Codex Close] fallback close_pids failed: {}",
                    err
                ));
            }
            let after_force_remaining = collect_running_pids(&remaining);
            if !after_force_remaining.is_empty() {
                return Err(
                    "failed to close managed Codex instance process; please close it manually and retry"
                        .to_string(),
                );
            }
        }
        close_captured_codex_direct_app_servers(&direct_app_server_pids, timeout_secs)?;

        let still_running = !collect_running_pids(&pids).is_empty();
        if still_running {
            return Err("无法关闭受管 Codex 实例进程，请手动关闭后重试".to_string());
        }
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        crate::modules::logger::log_info("正在关闭受管 Codex 实例...");

        let default_home = normalize_path_for_compare(
            &crate::modules::codex_account::get_codex_home()
                .to_string_lossy()
                .to_string(),
        );
        let mut target_app_dirs: HashSet<String> = HashSet::new();
        let mut includes_default = false;

        for home in codex_homes {
            let normalized_home = normalize_path_for_compare(home);
            if normalized_home.is_empty() {
                continue;
            }
            if normalized_home == default_home {
                includes_default = true;
                continue;
            }
            if let Some(app_dir) = get_managed_codex_windows_app_user_data_dir(home) {
                let normalized_app_dir = normalize_path_for_compare(&app_dir);
                if !normalized_app_dir.is_empty() {
                    target_app_dirs.insert(normalized_app_dir);
                }
            }
        }

        if target_app_dirs.is_empty() && !includes_default {
            crate::modules::logger::log_info("未提供可关闭的 Codex 实例目录");
            return Ok(());
        }

        let current_default_app_dirs = if includes_default {
            get_default_codex_windows_app_user_data_dirs(
                crate::modules::codex_account::get_codex_home()
                    .to_string_lossy()
                    .as_ref(),
            )
        } else {
            HashSet::new()
        };

        let matches_target = |dir: Option<&String>,
                              target_app_dirs: &HashSet<String>,
                              includes_default: bool| {
            match dir {
                Some(value) => {
                    let normalized = normalize_path_for_compare(value);
                    !normalized.is_empty()
                        && (target_app_dirs.contains(&normalized)
                            || (includes_default && current_default_app_dirs.contains(&normalized)))
                }
                None => includes_default,
            }
        };

        let entries = try_collect_codex_process_entries_complete()?;
        let mut pids: Vec<u32> = entries
            .iter()
            .filter_map(|(pid, dir)| {
                matches_target(dir.as_ref(), &target_app_dirs, includes_default).then_some(*pid)
            })
            .collect();
        pids.sort();
        pids.dedup();
        if pids.is_empty() {
            crate::modules::logger::log_info("受管 Codex 实例未在运行，无需关闭");
            return Ok(());
        }

        crate::modules::logger::log_info(&format!(
            "准备关闭 {} 个受管 Codex 主进程...",
            pids.len()
        ));
        let graceful_pids: Vec<u32> = pids
            .iter()
            .copied()
            .filter(|pid| request_codex_graceful_close(*pid))
            .collect();
        if graceful_pids.is_empty() {
            crate::modules::logger::log_warn(
                "[Codex Close] graceful taskkill failed for all targets, skip grace wait and force close directly",
            );
        } else {
            let graceful_wait_secs = timeout_secs.min(8).max(1);
            if wait_pids_exit(&graceful_pids, graceful_wait_secs) {
                let remaining = collect_running_pids(&pids);
                if remaining.is_empty() {
                    crate::modules::logger::log_info(&format!(
                        "[Codex Close] graceful close finished, targets={}",
                        summarize_pid_list_for_log(&pids)
                    ));
                    return Ok(());
                }
            }
        }
        let remaining = collect_running_pids(&pids);
        if !remaining.is_empty() {
            crate::modules::logger::log_warn(&format!(
                "[Codex Close] graceful close incomplete, retry force close for remaining pids={}",
                summarize_pid_list_for_log(&remaining)
            ));
            let force_close_error = close_windows_codex_main_pids(&remaining, timeout_secs).err();
            if let Some(err) = force_close_error.as_deref() {
                crate::modules::logger::log_warn(&format!(
                    "[Codex Close] force close_pids failed: {}",
                    err
                ));
            }
            let after_force_remaining = collect_running_pids(&remaining);
            if !after_force_remaining.is_empty() {
                return Err(force_close_error.unwrap_or_else(|| {
                    crate::modules::windows_operation::format_error(
                        "stop_process",
                        "无法关闭受管 Codex 实例进程",
                        "目标进程在等待超时后仍在运行",
                        None,
                        &after_force_remaining,
                        true,
                        true,
                        true,
                    )
                }));
            }
        }
        if includes_default
            && std::env::var("COCKPIT_CODEX_CLOSE_RESOURCE_CLEANUP")
                .ok()
                .as_deref()
                == Some("1")
        {
            let resource_pids = collect_codex_windows_resource_process_pids();
            if !resource_pids.is_empty() {
                crate::modules::logger::log_info(&format!(
                    "[Codex Close] closing bundled resource codex processes for default instance: {}",
                    summarize_pid_list_for_log(&resource_pids)
                ));
                let _ = close_pids(&resource_pids, timeout_secs.min(5).max(1));
            }
        }

        let still_running = !collect_running_pids(&pids).is_empty();
        if still_running {
            let remaining = collect_running_pids(&pids);
            return Err(crate::modules::windows_operation::format_error(
                "stop_process",
                "无法关闭受管 Codex 实例进程",
                "目标进程在等待超时后仍在运行",
                None,
                &remaining,
                true,
                true,
                true,
            ));
        }
        Ok(())
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (codex_homes, timeout_secs);
        Err("当前系统不支持 Codex 应用多开".to_string())
    }
}

pub fn is_trae_running_for_platform(
    platform: crate::modules::trae_account::TraePlatformKind,
) -> bool {
    !collect_trae_process_entries_for_platform(platform).is_empty()
}

/// 检查 OpenCode（桌面端）是否在运行
pub fn is_opencode_running() -> bool {
    #[cfg(target_os = "macos")]
    {
        // Use ps to avoid sysinfo TCC dialogs on macOS
        let app_lower = OPENCODE_APP_NAME.to_lowercase();
        let bundle_pattern = format!("{}.app/contents/", app_lower);
        if let Ok(output) = Command::new("ps")
            .args(["-axww", "-o", "command="])
            .output()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for line in stdout.lines() {
                let lower = line.trim().to_lowercase();
                if lower.contains(&bundle_pattern)
                    && !lower.contains("--type=")
                    && !lower.contains("crashpad_handler")
                {
                    return true;
                }
            }
        }
        return false;
    }

    #[cfg(not(target_os = "macos"))]
    {
        let mut system = System::new();
        system.refresh_processes_specifics(
            sysinfo::ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing()
                .with_exe(UpdateKind::OnlyIfNotSet)
                .with_cmd(UpdateKind::OnlyIfNotSet),
        );

        let current_pid = std::process::id();
        #[cfg(target_os = "windows")]
        let app_lower = OPENCODE_APP_NAME.to_lowercase();

        for (pid, process) in system.processes() {
            let pid_u32 = pid.as_u32();
            if pid_u32 == current_pid {
                continue;
            }

            let name = process.name().to_string_lossy().to_lowercase();
            let exe_path = process
                .exe()
                .and_then(|p| p.to_str())
                .unwrap_or("")
                .to_lowercase();

            let args = process.cmd();
            let args_str = args
                .iter()
                .map(|arg| arg.to_string_lossy().to_lowercase())
                .collect::<Vec<String>>()
                .join(" ");

            let is_helper = args_str.contains("--type=")
                || name.contains("helper")
                || name.contains("plugin")
                || name.contains("renderer")
                || name.contains("gpu")
                || name.contains("crashpad")
                || name.contains("utility")
                || name.contains("audio")
                || name.contains("sandbox")
                || exe_path.contains("crashpad");

            #[cfg(target_os = "windows")]
            {
                if (name == "opencode.exe"
                    || name == "opencode"
                    || name == app_lower
                    || exe_path.contains("opencode"))
                    && !is_helper
                {
                    return true;
                }
            }

            #[cfg(target_os = "linux")]
            {
                if (name.contains("opencode") || exe_path.contains("/opencode")) && !is_helper {
                    return true;
                }
            }
        }

        false
    }
}

fn get_opencode_pids() -> Vec<u32> {
    let mut pids = Vec::new();

    #[cfg(target_os = "macos")]
    {
        // Use ps to avoid sysinfo TCC dialogs on macOS
        let app_lower = OPENCODE_APP_NAME.to_lowercase();
        let bundle_pattern = format!("{}.app/contents/", app_lower);
        if let Ok(output) = Command::new("ps")
            .args(["-axww", "-o", "pid=,command="])
            .output()
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            for line in stdout.lines() {
                let line = line.trim();
                if line.is_empty() {
                    continue;
                }
                let mut parts = line.splitn(2, |ch: char| ch.is_whitespace());
                let pid_str = parts.next().unwrap_or("").trim();
                let cmdline = parts.next().unwrap_or("").trim();
                let pid = match pid_str.parse::<u32>() {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                let lower = cmdline.to_lowercase();
                if lower.contains(&bundle_pattern)
                    && !lower.contains("--type=")
                    && !lower.contains("crashpad_handler")
                {
                    pids.push(pid);
                }
            }
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        let mut system = System::new();
        system.refresh_processes_specifics(
            sysinfo::ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing()
                .with_exe(UpdateKind::OnlyIfNotSet)
                .with_cmd(UpdateKind::OnlyIfNotSet),
        );

        let current_pid = std::process::id();

        for (pid, process) in system.processes() {
            let pid_u32 = pid.as_u32();
            if pid_u32 == current_pid {
                continue;
            }

            let name = process.name().to_string_lossy().to_lowercase();
            let exe_path = process
                .exe()
                .and_then(|p| p.to_str())
                .unwrap_or("")
                .to_lowercase();

            let args = process.cmd();
            let args_str = args
                .iter()
                .map(|arg| arg.to_string_lossy().to_lowercase())
                .collect::<Vec<String>>()
                .join(" ");

            let is_helper = args_str.contains("--type=")
                || name.contains("helper")
                || name.contains("plugin")
                || name.contains("renderer")
                || name.contains("gpu")
                || name.contains("crashpad")
                || name.contains("utility")
                || name.contains("audio")
                || name.contains("sandbox")
                || exe_path.contains("crashpad");

            #[cfg(target_os = "windows")]
            {
                if (name.contains("opencode") || exe_path.contains("opencode")) && !is_helper {
                    pids.push(pid_u32);
                }
            }

            #[cfg(target_os = "linux")]
            {
                if (name.contains("opencode") || exe_path.contains("/opencode")) && !is_helper {
                    pids.push(pid_u32);
                }
            }
        }
    }

    if !pids.is_empty() {
        crate::modules::logger::log_info(&format!(
            "找到 {} 个 OpenCode 进程: {}",
            pids.len(),
            summarize_pid_list_for_log(&pids)
        ));
    }

    pids
}

/// 关闭 OpenCode（桌面端）
pub fn close_opencode(timeout_secs: u64) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let _ = timeout_secs;

    crate::modules::logger::log_info("正在关闭 OpenCode...");
    let pids = get_opencode_pids();
    if pids.is_empty() {
        crate::modules::logger::log_info("OpenCode 未在运行，无需关闭");
        return Ok(());
    }

    crate::modules::logger::log_info(&format!("准备关闭 {} 个 OpenCode 进程...", pids.len()));
    let _ = close_pids(&pids, timeout_secs);

    if is_opencode_running() {
        return Err("无法关闭 OpenCode 进程，请手动关闭后重试".to_string());
    }

    crate::modules::logger::log_info("OpenCode 已成功关闭");
    Ok(())
}

/// 启动 OpenCode（桌面端）
pub fn start_opencode_with_path(custom_path: Option<&str>) -> Result<(), String> {
    crate::modules::logger::log_info("正在启动 OpenCode...");

    #[cfg(target_os = "macos")]
    {
        let target =
            normalize_custom_path(custom_path).unwrap_or_else(|| OPENCODE_APP_NAME.to_string());

        let mut cmd = Command::new("open");
        sanitize_macos_gui_launch_env(&mut cmd);
        append_managed_proxy_env_to_open_args(&mut cmd);
        cmd.args(["-a", &target]);

        let output = cmd
            .output()
            .map_err(|e| format!("启动 OpenCode 失败: {}", e))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            if stderr.contains("Unable to find application") {
                return Err("APP_PATH_NOT_FOUND:opencode".to_string());
            }
            return Err(format!("启动 OpenCode 失败: {}", stderr));
        }
        crate::modules::logger::log_info(&format!("OpenCode 启动命令已发送: {}", target));
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let mut candidates = Vec::new();
        if let Some(custom) = normalize_custom_path(custom_path) {
            candidates.push(custom);
        }

        candidates.extend(
            windows_opencode_install_candidates()
                .into_iter()
                .map(|path| path.to_string_lossy().into_owned()),
        );

        for candidate in candidates {
            if candidate.contains('/') || candidate.contains('\\') {
                if !std::path::Path::new(&candidate).exists() {
                    continue;
                }
            }
            let mut cmd = Command::new(&candidate);
            apply_managed_proxy_env_to_command(&mut cmd);
            cmd.creation_flags(0x08000000);
            if spawn_command_with_trace(&mut cmd).is_ok() {
                crate::modules::logger::log_info(&format!("OpenCode 已启动: {}", candidate));
                return Ok(());
            }
        }

        return Err("APP_PATH_NOT_FOUND:opencode".to_string());
    }

    #[cfg(target_os = "linux")]
    {
        let mut candidates = Vec::new();
        if let Some(custom) = normalize_custom_path(custom_path) {
            candidates.push(custom);
        }

        candidates.push("/usr/bin/opencode".to_string());
        candidates.push("/opt/opencode/opencode".to_string());
        candidates.push("opencode".to_string());

        for candidate in candidates {
            if candidate.contains('/') {
                if !std::path::Path::new(&candidate).exists() {
                    continue;
                }
            }
            let mut cmd = Command::new(&candidate);
            apply_managed_proxy_env_to_command(&mut cmd);
            if spawn_command_with_trace(&mut cmd).is_ok() {
                crate::modules::logger::log_info(&format!("OpenCode 已启动: {}", candidate));
                return Ok(());
            }
        }

        return Err("APP_PATH_NOT_FOUND:opencode".to_string());
    }

    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    Err("不支持的操作系统".to_string())
}

pub fn find_pids_by_port(port: u16) -> Result<Vec<u32>, String> {
    let current_pid = std::process::id();
    let mut pids = HashSet::new();

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        let output = Command::new("lsof")
            .args(["-nP", &format!("-iTCP:{}", port), "-sTCP:LISTEN", "-t"])
            .output()
            .map_err(|e| format!("执行 lsof 失败: {}", e))?;

        let stdout = String::from_utf8_lossy(&output.stdout);
        for line in stdout.lines() {
            if let Ok(pid) = line.trim().parse::<u32>() {
                if pid != current_pid {
                    pids.insert(pid);
                }
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let output = Command::new("netstat")
            .creation_flags(CREATE_NO_WINDOW)
            .args(["-ano", "-p", "tcp"])
            .output()
            .map_err(|e| format!("执行 netstat 失败: {}", e))?;

        let stdout = String::from_utf8_lossy(&output.stdout);
        let port_suffix = format!(":{}", port);
        for line in stdout.lines() {
            let line = line.trim();
            if !line.starts_with("TCP") {
                continue;
            }
            let parts: Vec<&str> = line.split_whitespace().collect();
            if parts.len() < 5 {
                continue;
            }
            let local = parts[1];
            let state = parts[3];
            let pid_str = parts[4];
            if !state.eq_ignore_ascii_case("LISTENING") {
                continue;
            }
            if !local.ends_with(&port_suffix) {
                continue;
            }
            if let Ok(pid) = pid_str.parse::<u32>() {
                if pid != current_pid {
                    pids.insert(pid);
                }
            }
        }
    }

    let mut pids = pids.into_iter().collect::<Vec<_>>();
    pids.sort_unstable();
    Ok(pids)
}

pub fn is_port_in_use(port: u16) -> Result<bool, String> {
    Ok(!find_pids_by_port(port)?.is_empty())
}

fn kill_processes_by_pid(pids: &[u32]) -> Result<usize, String> {
    if pids.is_empty() {
        return Ok(0);
    }

    let mut cleaned = 0usize;
    let mut failed = Vec::new();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        for pid in pids {
            if *pid == 0 || !is_pid_running(*pid) {
                cleaned += 1;
                continue;
            }
            let output = Command::new("taskkill")
                .args(["/F", "/PID", &pid.to_string()])
                .creation_flags(0x08000000)
                .output();
            match output {
                Ok(out) if out.status.success() => cleaned += 1,
                Ok(out) => {
                    if !is_pid_running(*pid) {
                        cleaned += 1;
                    } else {
                        failed.push(format_kill_command_failure(
                            *pid,
                            "taskkill",
                            out.status,
                            &out.stderr,
                            &out.stdout,
                        ));
                    }
                }
                Err(e) => {
                    if !is_pid_running(*pid) {
                        cleaned += 1;
                    } else {
                        failed.push(format!("pid {}: taskkill failed: {}", pid, e));
                    }
                }
            }
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        for pid in pids {
            if *pid == 0 || !is_pid_running(*pid) {
                cleaned += 1;
                continue;
            }
            let output = Command::new("kill").args(["-9", &pid.to_string()]).output();
            match output {
                Ok(out) if out.status.success() => cleaned += 1,
                Ok(out) => {
                    if !is_pid_running(*pid) {
                        cleaned += 1;
                    } else {
                        failed.push(format_kill_command_failure(
                            *pid,
                            "kill",
                            out.status,
                            &out.stderr,
                            &out.stdout,
                        ));
                    }
                }
                Err(e) => {
                    if !is_pid_running(*pid) {
                        cleaned += 1;
                    } else {
                        failed.push(format!("pid {}: kill failed: {}", pid, e));
                    }
                }
            }
        }
    }

    if !failed.is_empty() {
        let original_reason = failed.join("; ");
        #[cfg(target_os = "windows")]
        {
            let remaining = collect_running_pids(&pids);
            return Err(crate::modules::windows_operation::format_error(
                "stop_process",
                "无法清理端口占用进程",
                &original_reason,
                None,
                &remaining,
                true,
                false,
                true,
            ));
        }
        #[cfg(not(target_os = "windows"))]
        return Err(format!("关闭进程失败: {}", original_reason));
    }

    Ok(cleaned)
}

pub fn kill_port_processes(port: u16) -> Result<usize, String> {
    let pids = find_pids_by_port(port)?;
    kill_processes_by_pid(&pids)
}
