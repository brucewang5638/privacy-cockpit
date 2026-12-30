use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{LazyLock, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Runtime,
    WebviewWindow, WebviewWindowBuilder, Window,
};

use crate::modules::{config, i18n, logger, main_window_state, process_memory, webview_creation};

pub const FLOATING_CARD_WINDOW_LABEL: &str = "floating-card";
pub const INSTANCE_FLOATING_CARD_WINDOW_LABEL_PREFIX: &str = "instance-floating-card-";
pub const FLOATING_CARD_CONTEXT_CHANGED_EVENT: &str = "floating-card:context-changed";
pub const FLOATING_CARD_APPEARANCE_CHANGED_EVENT: &str = "floating-card:appearance-changed";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FloatingCardAppearance {
    pub minimal: bool,
    pub background_opacity: f64,
}

impl From<&config::UserConfig> for FloatingCardAppearance {
    fn from(value: &config::UserConfig) -> Self {
        Self { minimal: value.floating_card_minimal, background_opacity: config::normalize_floating_card_background_opacity(value.floating_card_background_opacity) }
    }
}
pub use crate::modules::main_window_lifecycle::{
    destroy_main_window_to_tray, request_app_exit, resume_requested_main_window_restore,
    should_keep_alive_after_main_window_destroyed, show_main_window, show_main_window_and_navigate,
    show_main_window_and_navigate_async, take_pending_main_window_navigation, MAIN_WINDOW_LABEL,
};
#[cfg(windows)]
pub(crate) use crate::modules::main_window_lifecycle::watch_main_webview;
const FLOATING_CARD_WIDTH: f64 = 250.0;
const FLOATING_CARD_FULL_HEIGHT: f64 = 290.0;
const FLOATING_CARD_MINIMAL_HEIGHT: f64 = 110.0;
const FLOATING_CARD_MAX_HEIGHT: f64 = 520.0;
const FLOATING_CARD_DEFAULT_MARGIN: i32 = 20;
const INSTANCE_FLOATING_CARD_WINDOW_OFFSET_STEP: i32 = 28;
const FLOATING_CARD_NATIVE_CORNER_RADIUS: f64 = 15.0;
static FLOATING_CARD_INSTANCE_CONTEXTS: LazyLock<
    Mutex<HashMap<String, FloatingCardInstanceContext>>,
> = LazyLock::new(|| Mutex::new(HashMap::new()));

#[cfg(test)]
mod floating_card_size_tests {
    #[test]
    fn floating_card_initial_sizes_do_not_constrain_measured_content() {
        use super::floating_card_logical_size;
        for (minimal, height) in [(false, 242.0), (true, 86.0), (false, 416.0)] {
            assert_eq!(floating_card_logical_size(minimal, height).height, height);
        }
        assert_eq!(floating_card_logical_size(false, 630.0).height, 520.0);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FloatingCardInstanceContext {
    pub platform_id: String,
    pub instance_id: String,
    pub instance_name: String,
    pub bound_account_id: String,
}

fn is_instance_floating_card_window_label(label: &str) -> bool {
    label.starts_with(INSTANCE_FLOATING_CARD_WINDOW_LABEL_PREFIX)
}

fn sanitize_window_label_segment(value: &str) -> String {
    let mut sanitized = String::with_capacity(value.len());
    for ch in value.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            sanitized.push(ch);
        } else {
            sanitized.push('-');
        }
    }

    let trimmed = sanitized.trim_matches('-').trim_matches('_');
    if trimmed.is_empty() {
        "instance".to_string()
    } else {
        trimmed.to_string()
    }
}

fn build_instance_floating_card_window_label(context: &FloatingCardInstanceContext) -> String {
    format!(
        "{}{}-{}",
        INSTANCE_FLOATING_CARD_WINDOW_LABEL_PREFIX,
        sanitize_window_label_segment(&context.platform_id),
        sanitize_window_label_segment(&context.instance_id)
    )
}

fn emit_floating_card_context_changed<R: Runtime>(
    app: &AppHandle<R>,
    window_label: &str,
    context: Option<FloatingCardInstanceContext>,
) -> Result<(), String> {
    let Some(window) = app.get_webview_window(window_label) else {
        return Ok(());
    };

    window
        .emit(FLOATING_CARD_CONTEXT_CHANGED_EVENT, context)
        .map_err(|err| err.to_string())
}

pub fn get_floating_card_context(
    window_label: &str,
) -> Result<Option<FloatingCardInstanceContext>, String> {
    if !is_instance_floating_card_window_label(window_label) {
        return Ok(None);
    }

    FLOATING_CARD_INSTANCE_CONTEXTS
        .lock()
        .map_err(|_| "floating_card_context_lock_failed".to_string())
        .map(|contexts| contexts.get(window_label).cloned())
}

pub fn set_floating_card_instance_context<R: Runtime>(
    app: &AppHandle<R>,
    window_label: &str,
    context: FloatingCardInstanceContext,
) -> Result<(), String> {
    {
        let mut contexts = FLOATING_CARD_INSTANCE_CONTEXTS
            .lock()
            .map_err(|_| "floating_card_context_lock_failed".to_string())?;
        contexts.insert(window_label.to_string(), context.clone());
    }

    emit_floating_card_context_changed(app, window_label, Some(context))
}

fn floating_card_window_config(
    app: &AppHandle<impl Runtime>,
) -> Result<&tauri::utils::config::WindowConfig, String> {
    app.config()
        .app
        .windows
        .iter()
        .find(|item| item.label == FLOATING_CARD_WINDOW_LABEL)
        .ok_or_else(|| "floating_card_window_config_not_found".to_string())
}

fn clone_floating_card_window_config(
    app: &AppHandle<impl Runtime>,
    label: &str,
) -> Result<tauri::utils::config::WindowConfig, String> {
    let mut config = floating_card_window_config(app)?.clone();
    config.label = label.to_string();
    config.create = false;
    config.visible = false;
    if crate::modules::config::get_user_config().floating_card_minimal {
        config.height = FLOATING_CARD_MINIMAL_HEIGHT;
    }
    // The initial window height is only a placeholder until the WebView measures its content.
    config.min_height = Some(1.0);
    Ok(config)
}

fn ensure_floating_card_window_with_label<R: Runtime>(
    app: &AppHandle<R>,
    label: &str,
) -> Result<(WebviewWindow<R>, bool), String> {
    if let Some(window) = app.get_webview_window(label) {
        apply_native_floating_card_window_shape(&window)?;
        return Ok((window, false));
    }

    let window_config = clone_floating_card_window_config(app, label)?;
    let _creation = webview_creation::begin();
    let window = WebviewWindowBuilder::from_config(app, &window_config)
        .map_err(|err| err.to_string())?
        .build()
        .map_err(|err| err.to_string())?;

    apply_native_floating_card_window_shape(&window)?;
    logger::log_info(&format!("[FloatingCard] 悬浮卡片窗口已创建: {}", label));
    Ok((window, true))
}

#[cfg(not(target_os = "macos"))]
fn apply_native_floating_card_window_shape<R: Runtime>(
    _window: &WebviewWindow<R>,
) -> Result<(), String> {
    Ok(())
}

#[cfg(target_os = "macos")]
fn apply_native_floating_card_window_shape<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    use objc2_foundation::NSThread;
    use std::sync::mpsc;

    let ns_window = window.ns_window().map_err(|err| err.to_string())? as usize;

    if NSThread::isMainThread_class() {
        return unsafe { configure_floating_card_ns_window(ns_window as *mut std::ffi::c_void) };
    }

    let (tx, rx) = mpsc::channel();

    window
        .run_on_main_thread(move || {
            let result =
                unsafe { configure_floating_card_ns_window(ns_window as *mut std::ffi::c_void) };
            let _ = tx.send(result);
        })
        .map_err(|err| err.to_string())?;

    rx.recv()
        .map_err(|_| "floating_card_window_main_thread_channel_closed".to_string())?
}

#[cfg(target_os = "macos")]
unsafe fn configure_floating_card_ns_window(
    ns_window: *mut std::ffi::c_void,
) -> Result<(), String> {
    use objc2_app_kit::{NSColor, NSWindow};

    let window = ns_window
        .cast::<NSWindow>()
        .as_ref()
        .ok_or_else(|| "floating_card_ns_window_not_found".to_string())?;

    window.setOpaque(false);
    let clear_color = NSColor::clearColor();
    window.setBackgroundColor(Some(&clear_color));

    let content_view = window
        .contentView()
        .ok_or_else(|| "floating_card_content_view_not_found".to_string())?;
    apply_corner_mask_to_view(&content_view)?;

    if let Some(frame_view) = content_view.superview() {
        apply_corner_mask_to_view(&frame_view)?;
    }

    window.invalidateShadow();
    Ok(())
}

#[cfg(target_os = "macos")]
fn apply_corner_mask_to_view(view: &objc2_app_kit::NSView) -> Result<(), String> {
    use objc2::{msg_send, runtime::AnyObject};

    view.setWantsLayer(true);
    let layer: *mut AnyObject = unsafe { msg_send![view, layer] };
    if layer.is_null() {
        return Err("floating_card_view_layer_not_found".to_string());
    }

    unsafe {
        let _: () = msg_send![layer, setCornerRadius: FLOATING_CARD_NATIVE_CORNER_RADIUS];
        let _: () = msg_send![layer, setMasksToBounds: true];
    }
    Ok(())
}

pub fn apply_floating_card_always_on_top<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let Some(window) = app.get_webview_window(FLOATING_CARD_WINDOW_LABEL) else {
        return Ok(());
    };

    let config = config::get_user_config();
    window
        .set_always_on_top(config.floating_card_always_on_top)
        .map_err(|err| err.to_string())?;
    Ok(())
}

fn resolve_saved_floating_card_position() -> Option<PhysicalPosition<i32>> {
    let user_config = config::get_user_config();
    match (
        user_config.floating_card_position_x,
        user_config.floating_card_position_y,
    ) {
        (Some(x), Some(y)) => Some(PhysicalPosition::new(x, y)),
        _ => None,
    }
}

fn floating_card_position_in_work_area(
    saved: Option<PhysicalPosition<i32>>,
    work_area: &tauri::PhysicalRect<i32, u32>,
    window_size: PhysicalSize<u32>,
    stack_offset: i32,
) -> Result<PhysicalPosition<i32>, String> {
    let window_width = i32::try_from(window_size.width)
        .map_err(|_| "floating_card_window_width_overflow".to_string())?;
    let window_height = i32::try_from(window_size.height)
        .map_err(|_| "floating_card_window_height_overflow".to_string())?;
    let work_area_width = i32::try_from(work_area.size.width)
        .map_err(|_| "floating_card_monitor_width_overflow".to_string())?;
    let work_area_height = i32::try_from(work_area.size.height)
        .map_err(|_| "floating_card_monitor_height_overflow".to_string())?;

    let min_x = work_area.position.x;
    let min_y = work_area.position.y;
    let max_x = (min_x + work_area_width - window_width).max(min_x);
    let max_y = (min_y + work_area_height - window_height).max(min_y);
    let position = saved.unwrap_or_else(|| {
        PhysicalPosition::new(
            max_x - FLOATING_CARD_DEFAULT_MARGIN - stack_offset,
            min_y + FLOATING_CARD_DEFAULT_MARGIN + stack_offset,
        )
    });

    Ok(PhysicalPosition::new(
        position.x.clamp(min_x, max_x),
        position.y.clamp(min_y, max_y),
    ))
}

fn floating_card_initial_height(minimal: bool) -> f64 {
    if minimal {
        FLOATING_CARD_MINIMAL_HEIGHT
    } else {
        FLOATING_CARD_FULL_HEIGHT
    }
}

fn floating_card_logical_size(minimal: bool, requested_height: f64) -> LogicalSize<f64> {
    let height = if requested_height.is_finite() && requested_height > 0.0 {
        requested_height.clamp(1.0, FLOATING_CARD_MAX_HEIGHT)
    } else {
        floating_card_initial_height(minimal)
    };
    LogicalSize::new(FLOATING_CARD_WIDTH, height)
}

pub fn resize_floating_card_window<R: Runtime>(
    window: &Window<R>,
    height: f64,
) -> Result<(), String> {
    let label = window.label();
    if label != FLOATING_CARD_WINDOW_LABEL && !is_instance_floating_card_window_label(label) {
        return Err("invalid_floating_card_window".to_string());
    }
    let minimal = config::get_user_config().floating_card_minimal;
    window
        .set_size(floating_card_logical_size(minimal, height))
        .map_err(|err| err.to_string())
}

fn count_visible_instance_floating_card_windows<R: Runtime>(app: &AppHandle<R>) -> usize {
    app.webview_windows()
        .values()
        .filter(|window| {
            is_instance_floating_card_window_label(window.label())
                && window.is_visible().unwrap_or(false)
        })
        .count()
}

fn apply_floating_card_position<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
    created: bool,
    minimal: bool,
) -> Result<(), String> {
    let instance = is_instance_floating_card_window_label(window.label());
    let saved = if instance {
        None
    } else {
        resolve_saved_floating_card_position()
    };
    let saved_monitor = saved
        .map(|position| app.monitor_from_point(f64::from(position.x), f64::from(position.y)))
        .transpose()
        .map_err(|err| err.to_string())?
        .flatten();
    let (monitor, saved) = match saved_monitor {
        Some(monitor) => (Some(monitor), saved),
        None => (app.primary_monitor().map_err(|err| err.to_string())?, None),
    };
    let Some(monitor) = monitor else {
        if instance {
            return Ok(());
        }
        return window
            .set_position(PhysicalPosition::new(
                FLOATING_CARD_DEFAULT_MARGIN,
                FLOATING_CARD_DEFAULT_MARGIN,
            ))
            .map_err(|err| err.to_string());
    };

    #[cfg(target_os = "windows")]
    let size = {
        let height = if created {
            floating_card_initial_height(minimal)
        } else {
            window
                .inner_size()
                .map_err(|err| err.to_string())?
                .to_logical::<f64>(window.scale_factor().map_err(|err| err.to_string())?)
                .height
        };
        // Window creation can take place on a different screen. Use the same
        // destination DPI for clamping and for the physical size before show.
        floating_card_logical_size(minimal, height).to_physical::<u32>(monitor.scale_factor())
    };
    #[cfg(not(target_os = "windows"))]
    let size = {
        let _ = (created, minimal);
        window.outer_size().map_err(|err| err.to_string())?
    };

    let offset = if instance {
        i32::try_from(count_visible_instance_floating_card_windows(app))
            .map_err(|_| "floating_card_instance_stack_overflow".to_string())?
            * INSTANCE_FLOATING_CARD_WINDOW_OFFSET_STEP
    } else {
        0
    };
    let position = floating_card_position_in_work_area(saved, monitor.work_area(), size, offset)?;
    window
        .set_position(position)
        .map_err(|err| err.to_string())?;
    #[cfg(target_os = "windows")]
    window.set_size(size).map_err(|err| err.to_string())?;
    Ok(())
}

pub fn show_floating_card_window<R: Runtime>(
    app: &AppHandle<R>,
    focus: bool,
) -> Result<(), String> {
    let (window, created) =
        ensure_floating_card_window_with_label(app, FLOATING_CARD_WINDOW_LABEL)?;
    let config = config::get_user_config();

    apply_floating_card_position(app, &window, created, config.floating_card_minimal)?;
    window
        .set_always_on_top(config.floating_card_always_on_top)
        .map_err(|err| err.to_string())?;
    window.show().map_err(|err| err.to_string())?;
    window.unminimize().map_err(|err| err.to_string())?;
    if focus {
        window.set_focus().map_err(|err| err.to_string())?;
    }

    #[cfg(target_os = "macos")]
    reassert_presence_policy(app);

    Ok(())
}

pub fn show_instance_floating_card_window<R: Runtime>(
    app: &AppHandle<R>,
    context: FloatingCardInstanceContext,
    focus: bool,
) -> Result<(), String> {
    let window_label = build_instance_floating_card_window_label(&context);
    let (window, created) = ensure_floating_card_window_with_label(app, &window_label)?;

    set_floating_card_instance_context(app, &window_label, context)?;
    if created {
        let config = config::get_user_config();
        apply_floating_card_position(app, &window, true, config.floating_card_minimal)?;
        window
            .set_always_on_top(config.floating_card_always_on_top)
            .map_err(|err| err.to_string())?;
    }
    window.show().map_err(|err| err.to_string())?;
    window.unminimize().map_err(|err| err.to_string())?;
    if focus {
        window.set_focus().map_err(|err| err.to_string())?;
    }

    #[cfg(target_os = "macos")]
    reassert_presence_policy(app);

    Ok(())
}

pub fn show_floating_card_window_on_startup<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let config = config::get_user_config();
    if !config.floating_card_show_on_startup {
        return Ok(());
    }

    show_floating_card_window(app, false)
}

pub fn hide_floating_card_window<R: Runtime>(
    app: &AppHandle<R>,
    notify: bool,
) -> Result<(), String> {
    let Some(window) = app.get_webview_window(FLOATING_CARD_WINDOW_LABEL) else {
        return Ok(());
    };

    window.hide().map_err(|err| err.to_string())?;
    if notify {
        send_hidden_notification(app);
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn send_hidden_notification<R: Runtime>(app: &AppHandle<R>) {
    use tauri_plugin_notification::NotificationExt;

    let locale = config::get_user_config().language;
    let title = i18n::translate(&locale, "floatingCard.hiddenNotification.title", &[]);
    let body = i18n::translate(&locale, "floatingCard.hiddenNotification.body", &[]);

    if let Err(err) = app.notification().builder().title(&title).body(body).show() {
        logger::log_warn(&format!("[FloatingCard] 发送关闭引导通知失败: {}", err));
    }
}

#[cfg(target_os = "macos")]
fn send_hidden_notification<R: Runtime>(app: &AppHandle<R>) {
    let locale = config::get_user_config().language;
    let title = i18n::translate(&locale, "floatingCard.hiddenNotification.title", &[]);
    let body = i18n::translate(&locale, "floatingCard.hiddenNotification.body", &[]);
    let bundle_identifier = app.config().identifier.to_string();

    std::thread::spawn(move || {
        let mut notification = mac_notification_sys::Notification::new();
        notification
            .title(title.as_str())
            .message(body.as_str())
            .wait_for_click(false)
            .asynchronous(true);

        if let Err(err) = mac_notification_sys::set_application(&bundle_identifier) {
            logger::log_warn(&format!("[FloatingCard] 设置通知应用标识失败: {}", err));
        }

        if let Err(err) = notification.send() {
            logger::log_warn(&format!("[FloatingCard] 发送关闭引导通知失败: {}", err));
        }
    });
}
