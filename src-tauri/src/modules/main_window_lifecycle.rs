//! Independent main-window lifecycle module.
//!
//! Owns main-window tray destroy/restore state, WebView2 crash recovery,
//! pending navigation deferral, and application exit signaling so the legacy
//! `floating_card_window` module can never block or break main-window recovery.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow, WebviewWindowBuilder, Window};

use crate::modules::{logger, main_window_state, process_memory, webview_creation};

pub const MAIN_WINDOW_LABEL: &str = "main";

static PENDING_MAIN_WINDOW_NAVIGATION: Mutex<Option<String>> = Mutex::new(None);
static APP_EXIT_REQUESTED: AtomicBool = AtomicBool::new(false);
static MAIN_WINDOW_TRAY_STATE: Mutex<MainWindowTrayState> = Mutex::new(MainWindowTrayState {
    destroyed_to_tray: false,
    restore_requested: false,
    #[cfg(windows)]
    browser_exited: None,
});

#[derive(Default)]
struct MainWindowTrayState {
    destroyed_to_tray: bool,
    restore_requested: bool,
    #[cfg(windows)]
    browser_exited: Option<std::sync::Arc<AtomicBool>>,
}

impl MainWindowTrayState {
    #[cfg(windows)]
    fn watch_browser(&mut self) -> std::sync::Arc<AtomicBool> {
        let exited = std::sync::Arc::new(AtomicBool::new(false));
        self.browser_exited = Some(exited.clone());
        exited
    }

    fn browser_exited(&self) -> bool {
        #[cfg(windows)]
        {
            self.browser_exited
                .as_ref()
                .is_some_and(|flag| flag.load(Ordering::Acquire))
        }
        #[cfg(not(windows))]
        false
    }

    fn needs_new_webview(&self, window_present: bool) -> bool {
        !window_present || self.destroyed_to_tray || self.browser_exited()
    }

    #[cfg(any(windows, test))]
    fn claim_renderer_reload(
        &self,
        previous: &mut Option<std::time::Instant>,
        now: std::time::Instant,
        exiting: bool,
    ) -> bool {
        if exiting
            || self.destroyed_to_tray
            || self.browser_exited()
            || previous.is_some_and(|last| now.duration_since(last).as_secs() < 60)
        {
            return false;
        }
        *previous = Some(now);
        true
    }

    fn begin_destroy(&mut self, restore: bool) {
        self.destroyed_to_tray = true;
        self.restore_requested |= restore;
    }

    fn cancel_destroy(&mut self) {
        self.destroyed_to_tray = false;
        self.restore_requested = false;
    }

    fn defer_restore(&mut self, window_present: bool) -> bool {
        self.restore_requested = self.destroyed_to_tray && window_present;
        self.restore_requested
    }

    fn take_restore_request(&mut self) -> bool {
        std::mem::take(&mut self.restore_requested)
    }
}

fn main_window_tray_state() -> std::sync::MutexGuard<'static, MainWindowTrayState> {
    MAIN_WINDOW_TRAY_STATE
        .lock()
        .unwrap_or_else(|error| error.into_inner())
}

fn main_window_config(
    app: &AppHandle<impl Runtime>,
) -> Result<&tauri::utils::config::WindowConfig, String> {
    app.config()
        .app
        .windows
        .iter()
        .find(|item| item.label == MAIN_WINDOW_LABEL)
        .ok_or_else(|| "main_window_config_not_found".to_string())
}

fn clone_main_window_config(
    app: &AppHandle<impl Runtime>,
) -> Result<tauri::utils::config::WindowConfig, String> {
    let mut config = main_window_config(app)?.clone();
    config.create = false;
    config.visible = false;
    main_window_state::apply_state_to_recreated_window_config(&mut config);
    Ok(config)
}

#[cfg(windows)]
fn record_main_process_failure(
    exited: &AtomicBool,
    kind: webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PROCESS_FAILED_KIND,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;

    if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED
        && !exited.swap(true, Ordering::AcqRel)
    {
        logger::log_warn("[Window] WebView2 browser exited; recreate on next open");
    }
}

#[cfg(windows)]
pub(crate) fn watch_main_webview<R: Runtime>(window: &WebviewWindow<R>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2ProcessFailedEventArgs2,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
        COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY,
    };
    use webview2_com::ProcessFailedEventHandler;
    use windows_core::Interface;

    let exited = main_window_tray_state().watch_browser();
    if let Err(err) = window.with_webview(move |webview| {
        let mut last_reload = None;
        let handler = ProcessFailedEventHandler::create(Box::new(move |sender, args| {
            if let Some(args) = args {
                let mut kind = Default::default();
                // SAFETY: WebView2 supplies the event arguments on its UI thread.
                unsafe { args.ProcessFailedKind(&mut kind)? };
                record_main_process_failure(&exited, kind);
                if kind != COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                    return Ok(());
                }
                let details = args.cast::<ICoreWebView2ProcessFailedEventArgs2>().ok();
                let mut reason = Default::default();
                let mut code = 0;
                // SAFETY: Optional diagnostics are queried on the callback thread.
                let (reason, code) = unsafe {
                    (
                        details.as_ref().and_then(|d| d.Reason(&mut reason).ok().map(|_| reason)),
                        details.as_ref().and_then(|d| d.ExitCode(&mut code).ok().map(|_| code)),
                    )
                };
                let reload = {
                    let state = main_window_tray_state();
                    state
                        .browser_exited
                        .as_ref()
                        .is_some_and(|flag| std::sync::Arc::ptr_eq(flag, &exited))
                        && state.claim_renderer_reload(
                            &mut last_reload,
                            std::time::Instant::now(),
                            APP_EXIT_REQUESTED.load(Ordering::SeqCst)
                                || super::app_lifecycle::is_shutdown_started(),
                        )
                };
                logger::log_warn(&format!(
                    "[Window] WebView2 renderer exited: reason={reason:?}, oom={:?}, exit_code={code:?}, system_commit_remaining_mib={:?}, reload={reload}",
                    reason.map(|value| value == COREWEBVIEW2_PROCESS_FAILED_REASON_OUT_OF_MEMORY),
                    process_memory::remaining_commit_bytes().map(|bytes| bytes / (1024 * 1024)),
                ));
                if reload {
                    if let Some(view) = sender {
                        // SAFETY: Reload the event source on its UI thread without retaining it.
                        if let Err(err) = unsafe { view.Reload() } {
                            logger::log_warn(&format!("[Window] WebView2 renderer reload failed: {err}"));
                        }
                    } else {
                        logger::log_warn("[Window] WebView2 renderer reload unavailable: missing sender");
                    }
                }
            }
            Ok(())
        }));
        let mut token = 0;
        // SAFETY: Wry provides the controller on its owning thread.
        let result = unsafe {
            webview
                .controller()
                .CoreWebView2()
                .and_then(|view| view.add_ProcessFailed(&handler, &mut token))
        };
        if let Err(err) = result {
            logger::log_warn(&format!("[Window] Cannot watch WebView2 process: {err}"));
        }
    }) {
        logger::log_warn(&format!("[Window] Cannot access main WebView2: {err}"));
    }
}

fn ensure_main_window<R: Runtime>(app: &AppHandle<R>) -> Result<(WebviewWindow<R>, bool), String> {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        return Ok((window, false));
    }

    let destroyed_to_tray = main_window_tray_state().destroyed_to_tray;
    logger::log_info(&format!(
        "[Window] 开始重建主窗口 WebView (destroyed_to_tray={})",
        destroyed_to_tray
    ));
    let window_config = clone_main_window_config(app)?;
    let _creation = webview_creation::begin();
    let window = WebviewWindowBuilder::from_config(app, &window_config)
        .map_err(|err| err.to_string())?
        .build()
        .map_err(|err| {
            format!(
                "重建主窗口失败（destroyed_to_tray={}）: {}",
                destroyed_to_tray, err
            )
        })?;

    main_window_state::restore_to_window(&window);
    #[cfg(target_os = "windows")]
    crate::modules::main_window_theme::apply_to_window(&window);

    logger::log_info("[Window] WebView 主窗口已重新创建");
    Ok((window, true))
}

fn set_pending_main_window_navigation(page: &str) -> Result<(), String> {
    let mut pending = PENDING_MAIN_WINDOW_NAVIGATION
        .lock()
        .map_err(|_| "main_window_navigation_lock_failed".to_string())?;
    *pending = Some(page.to_string());
    Ok(())
}

pub fn take_pending_main_window_navigation() -> Result<Option<String>, String> {
    PENDING_MAIN_WINDOW_NAVIGATION
        .lock()
        .map_err(|_| "main_window_navigation_lock_failed".to_string())
        .map(|mut pending| pending.take())
}

pub fn request_app_exit() {
    APP_EXIT_REQUESTED.store(true, Ordering::SeqCst);
}

pub fn should_keep_alive_after_main_window_destroyed() -> bool {
    main_window_tray_state().destroyed_to_tray && !APP_EXIT_REQUESTED.load(Ordering::SeqCst)
}

pub fn resume_requested_main_window_restore<R: Runtime>(app: &AppHandle<R>) {
    let restore_requested = main_window_tray_state().take_restore_request();
    if restore_requested
        && !APP_EXIT_REQUESTED.load(Ordering::SeqCst)
        && !super::app_lifecycle::is_shutdown_started()
    {
        if let Err(err) = show_main_window(app) {
            logger::log_warn(&format!("[Window] 托盘销毁后恢复主窗口失败: {}", err));
        }
    }
}

pub fn destroy_main_window_to_tray<R: Runtime>(window: &Window<R>) -> Result<(), String> {
    destroy_main_window(window, false)
}

fn destroy_main_window<R: Runtime>(window: &Window<R>, restore: bool) -> Result<(), String> {
    main_window_state::capture_and_save_from_window_handle(window);
    main_window_tray_state().begin_destroy(restore);
    if let Err(err) = window.destroy() {
        main_window_tray_state().cancel_destroy();
        return Err(err.to_string());
    }
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_millis(300));
        process_memory::trim_idle_process_memory();
    });
    logger::log_info("[Window] 主窗口 WebView 已销毁并保留托盘进程");
    Ok(())
}

pub fn show_main_window_and_navigate<R: Runtime>(
    app: &AppHandle<R>,
    page: &str,
) -> Result<(), String> {
    let window_present = app.get_webview_window(MAIN_WINDOW_LABEL).is_some();
    let should_defer_navigation = main_window_tray_state().needs_new_webview(window_present);
    if should_defer_navigation {
        set_pending_main_window_navigation(page)?;
        logger::log_info(&format!("[Window] 主窗口将重建，延迟导航到: {}", page));
    }
    if let Err(err) = show_main_window(app) {
        if should_defer_navigation {
            let _ = take_pending_main_window_navigation();
        }
        return Err(err);
    }
    if should_defer_navigation {
        return Ok(());
    }
    if let Err(err) = app.emit("tray:navigate", page.to_string()) {
        return Err(err.to_string());
    }
    Ok(())
}

pub async fn show_main_window_and_navigate_async<R: Runtime>(
    app: AppHandle<R>,
    page: String,
) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_for_task = app.clone();
    app.run_on_main_thread(move || {
        let result = show_main_window_and_navigate(&app_for_task, &page);
        let _ = tx.send(result);
    })
    .map_err(|err| format!("调度主线程重建主窗口失败: {}", err))?;
    rx.await
        .map_err(|_| "主线程重建主窗口任务已取消".to_string())?
}

fn queue_main_window_open<R: Runtime>(app: AppHandle<R>) {
    tauri::async_runtime::spawn(async move {
        let target = app.clone();
        let queued = app.run_on_main_thread(move || {
            if let Err(err) = show_main_window(&target) {
                logger::log_warn(&format!("[Window] 延后打开主窗口失败: {}", err));
            }
        });
        if let Err(err) = queued {
            logger::log_warn(&format!("[Window] 调度延后打开主窗口失败: {}", err));
        }
    });
}

pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    if APP_EXIT_REQUESTED.load(Ordering::SeqCst) || super::app_lifecycle::is_shutdown_started() {
        return Ok(());
    }
    let window_present = app.get_webview_window(MAIN_WINDOW_LABEL).is_some();
    if main_window_tray_state().defer_restore(window_present) {
        return Ok(());
    }
    if !window_present {
        let app = app.clone();
        if webview_creation::defer(move || queue_main_window_open(app)) {
            logger::log_info("[Window] WebView 正在创建，完成后再打开主窗口");
            return Ok(());
        }
    }
    #[cfg(windows)]
    if window_present && main_window_tray_state().browser_exited() {
        if APP_EXIT_REQUESTED.load(Ordering::SeqCst) || super::app_lifecycle::is_shutdown_started()
        {
            return Ok(());
        }
        if let Some(window) = app.get_window(MAIN_WINDOW_LABEL) {
            return destroy_main_window(&window, true);
        }
    }
    let (window, created) = ensure_main_window(app)?;
    if created {
        *main_window_tray_state() = MainWindowTrayState::default();
        #[cfg(windows)]
        watch_main_webview(&window);
    }

    logger::log_info(&format!("[Window] 尝试恢复主窗口 (recreated={})", created));
    #[cfg(target_os = "macos")]
    show_macos_application(app);

    window.show().map_err(|err| err.to_string())?;
    window.unminimize().map_err(|err| err.to_string())?;

    if let Err(err) = window.set_focus() {
        logger::log_warn(&format!("[Window] WebView 主窗口聚焦失败: {}", err));
    }

    #[cfg(target_os = "macos")]
    activate_macos_application(app);
    process_memory::sync_main_webview_memory_target(app);

    if created {
        logger::log_info("[Window] 主窗口恢复完成，前端将重新加载");
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn show_macos_application<R: Runtime>(app: &AppHandle<R>) {
    if let Err(err) = app.show() {
        logger::log_warn(&format!("[Window] macOS 应用取消隐藏失败: {}", err));
    }
}

#[cfg(target_os = "macos")]
fn activate_macos_application<R: Runtime>(app: &AppHandle<R>) {
    let app_for_presence = app.clone();
    if let Err(err) = app.run_on_main_thread(move || {
        use objc2_app_kit::NSApplication;
        use objc2_foundation::MainThreadMarker;

        let Some(marker) = MainThreadMarker::new() else {
            return;
        };
        let ns_app = NSApplication::sharedApplication(marker);
        ns_app.unhide(None);
        #[allow(deprecated)]
        ns_app.activateIgnoringOtherApps(true);
        crate::modules::app_presence::apply_configured_policy(&app_for_presence);
    }) {
        logger::log_warn(&format!("[Window] macOS 应用激活失败: {}", err));
    }
}

#[cfg(test)]
mod main_window_tests {
    use super::MainWindowTrayState;

    #[test]
    fn renderer_exit_does_not_loop_or_reopen_a_closing_window() {
        use std::time::{Duration, Instant};

        let mut state = MainWindowTrayState::default();
        let now = Instant::now();
        let mut previous = None;
        assert!(!state.claim_renderer_reload(&mut previous, now, true));
        state.begin_destroy(false);
        assert!(!state.claim_renderer_reload(&mut previous, now, false));
        state.cancel_destroy();
        assert!(state.claim_renderer_reload(&mut previous, now, false));
        for seconds in [0, 1, 59] {
            assert!(!state.claim_renderer_reload(
                &mut previous,
                now + Duration::from_secs(seconds),
                false
            ));
        }
        assert!(state.claim_renderer_reload(&mut previous, now + Duration::from_secs(60), false));
        assert!(!state.needs_new_webview(true));
    }

    #[test]
    fn tray_close_waits_for_a_show_request_and_coalesces_repeated_opens() {
        let mut state = MainWindowTrayState::default();
        assert!(state.needs_new_webview(false));
        assert!(!state.needs_new_webview(true));
        state.begin_destroy(false);
        assert!(state.needs_new_webview(true));
        assert!(!state.take_restore_request());
        assert!(state.defer_restore(true));
        assert!(state.defer_restore(true));
        assert!(state.take_restore_request());
        assert!(!state.take_restore_request());
    }

    #[cfg(windows)]
    #[test]
    fn only_browser_exit_invalidates_the_current_controller() {
        use super::record_main_process_failure;
        use webview2_com::Microsoft::Web::WebView2::Win32::{
            COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED as BROWSER_EXIT,
            COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED as GPU_EXIT,
            COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED as RENDERER_EXIT,
        };

        let mut state = MainWindowTrayState::default();
        let original = state.watch_browser();
        record_main_process_failure(&original, GPU_EXIT);
        record_main_process_failure(&original, RENDERER_EXIT);
        assert!(!state.needs_new_webview(true));
        record_main_process_failure(&original, BROWSER_EXIT);
        assert!(state.needs_new_webview(true));
        assert!(!state.claim_renderer_reload(&mut None, std::time::Instant::now(), false));
        assert!(!state.take_restore_request());

        state.begin_destroy(true);
        state.cancel_destroy();
        assert!(!state.defer_restore(true));
        assert!(state.browser_exited());
        state.begin_destroy(true);
        assert!(state.take_restore_request());
        assert!(!state.take_restore_request());

        let mut replacement = MainWindowTrayState::default();
        let current = replacement.watch_browser();
        record_main_process_failure(&original, BROWSER_EXIT);
        assert!(!replacement.needs_new_webview(true));
        record_main_process_failure(&current, BROWSER_EXIT);
        assert!(replacement.needs_new_webview(true));
    }
}
