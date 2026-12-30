//! Independent main-window lifecycle facade.
//!
//! Decouples tray/global callers from the legacy `floating_card_window` module
//! so retiring the floating card UI cannot break main-window recovery, navigation,
//! or application shutdown.

use tauri::{AppHandle, Runtime};

/// Shows or restores the main application window (recreating its webview if destroyed to tray).
pub fn show_main_window<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    crate::modules::floating_card_window::show_main_window(app)
}

/// Shows or restores the main window and navigates it to `target`.
pub fn show_main_window_and_navigate<R: Runtime>(
    app: &AppHandle<R>,
    target: &str,
) -> Result<(), String> {
    crate::modules::floating_card_window::show_main_window_and_navigate(app, target)
}

/// Signals an explicit user-initiated application exit.
pub fn request_app_exit() {
    crate::modules::floating_card_window::request_app_exit();
}
