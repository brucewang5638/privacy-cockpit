use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Runtime,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

use crate::modules::logger;

pub const MASCOT_PERCH_WINDOW_LABEL: &str = "mascot-perch";
pub const MASCOT_PERCH_MODE_EVENT: &str = "mascot-perch:mode";
const MAIN_WINDOW_LABEL: &str = "main";

pub const PERCH_SIZE_LOGICAL: f64 = 104.0;
pub const TITLEBAR_HEIGHT_LOGICAL: f64 = 42.0;
pub const PERCH_RIGHT_INSET_LOGICAL: f64 = 250.0;
/// `squirrel-rig` canvas carries ~10% transparent padding below the paws.
/// Extending 10 logical px below the 42px titlebar rests the paws flush on its bottom divider,
/// while the upper body and ears break above the top edge of the main window.
pub const PERCH_FEET_OVERLAP_LOGICAL: f64 = 10.0;
const PERCH_TOP_TOLERANCE_LOGICAL: f64 = 6.0;
const PERCH_MIN_LEFT_CLEARANCE_LOGICAL: f64 = 220.0;
const PERCH_MIN_RIGHT_CLEARANCE_LOGICAL: f64 = 110.0;

#[derive(Debug, Clone, Copy, PartialEq)]
struct PerchState {
    enabled: bool,
    suppressed: bool,
    right_inset_logical: f64,
}

static PERCH_STATE: Mutex<PerchState> = Mutex::new(PerchState {
    enabled: true,
    suppressed: false,
    right_inset_logical: PERCH_RIGHT_INSET_LOGICAL,
});

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PerchModePayload {
    /// "perched" | "docked" | "hidden"
    pub mode: String,
    pub anchor_right_px: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PerchPlacement {
    Hidden,
    Docked,
    Perched {
        position: PhysicalPosition<i32>,
        anchor_right_px: f64,
    },
}

fn read_state() -> PerchState {
    PERCH_STATE
        .lock()
        .map(|guard| *guard)
        .unwrap_or_else(|err| *err.into_inner())
}

fn write_state(enabled: bool, suppressed: bool, right_inset_logical: Option<f64>) {
    let mut guard = PERCH_STATE
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    guard.enabled = enabled;
    guard.suppressed = suppressed;
    if let Some(inset) = right_inset_logical {
        if inset.is_finite() && inset >= 0.0 {
            guard.right_inset_logical = inset;
        }
    }
}

pub fn compute_perch_placement(
    enabled: bool,
    suppressed: bool,
    main_visible: bool,
    main_minimized: bool,
    main_maximized: bool,
    main_pos: PhysicalPosition<i32>,
    main_size: PhysicalSize<u32>,
    work_area_top: i32,
    scale_factor: f64,
    right_inset_logical: f64,
) -> PerchPlacement {
    if !enabled || suppressed || !main_visible || main_minimized {
        return PerchPlacement::Hidden;
    }
    if main_maximized {
        return PerchPlacement::Docked;
    }

    let scale = if scale_factor.is_finite() && scale_factor > 0.0 {
        scale_factor
    } else {
        1.0
    };
    let main_w = i32::try_from(main_size.width).unwrap_or(i32::MAX);
    let size_px = (PERCH_SIZE_LOGICAL * scale).round() as i32;
    let right_inset_px = (right_inset_logical * scale).round() as i32;
    let above_window_px =
        ((PERCH_SIZE_LOGICAL - TITLEBAR_HEIGHT_LOGICAL - PERCH_FEET_OVERLAP_LOGICAL) * scale)
            .round() as i32;
    let min_left_px = (PERCH_MIN_LEFT_CLEARANCE_LOGICAL * scale).round() as i32;
    let min_right_px = (PERCH_MIN_RIGHT_CLEARANCE_LOGICAL * scale).round() as i32;
    let top_tolerance_px = (PERCH_TOP_TOLERANCE_LOGICAL * scale).round() as i32;

    let perch_y = main_pos.y - above_window_px;
    if perch_y < work_area_top - top_tolerance_px {
        return PerchPlacement::Docked;
    }

    let min_x = main_pos.x.saturating_add(min_left_px);
    let max_x = main_pos
        .x
        .saturating_add(main_w)
        .saturating_sub(min_right_px)
        .max(min_x);
    let desired_x = main_pos
        .x
        .saturating_add(main_w)
        .saturating_sub(right_inset_px + size_px);
    let perch_x = desired_x.clamp(min_x, max_x);

    let center_from_right_px =
        (main_pos.x.saturating_add(main_w) - (perch_x + size_px / 2)) as f64;
    let anchor_right_px = (center_from_right_px / scale).max(60.0);

    PerchPlacement::Perched {
        position: PhysicalPosition::new(perch_x, perch_y),
        anchor_right_px,
    }
}

#[cfg(target_os = "windows")]
fn attach_owner_to_main<R: Runtime>(
    perch: &WebviewWindow<R>,
    main: &WebviewWindow<R>,
) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowLongPtrW, GWLP_HWNDPARENT};

    let (Ok(perch_hwnd), Ok(main_hwnd)) = (perch.hwnd(), main.hwnd()) else {
        return;
    };
    if perch_hwnd.0.is_null() || main_hwnd.0.is_null() {
        return;
    }
    unsafe {
        let _ = SetWindowLongPtrW(
            HWND(perch_hwnd.0),
            GWLP_HWNDPARENT,
            main_hwnd.0 as isize,
        );
    }
}

fn ensure_perch_window<R: Runtime>(
    app: &AppHandle<R>,
    main: &WebviewWindow<R>,
) -> Result<WebviewWindow<R>, String> {
    if let Some(existing) = app.get_webview_window(MASCOT_PERCH_WINDOW_LABEL) {
        return Ok(existing);
    }

    let window = WebviewWindowBuilder::new(
        app,
        MASCOT_PERCH_WINDOW_LABEL,
        WebviewUrl::App("index.html?mascotPerch=1".into()),
    )
    .title("Songsong Mascot")
    .inner_size(PERCH_SIZE_LOGICAL, PERCH_SIZE_LOGICAL)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .resizable(false)
    .skip_taskbar(true)
    .focused(false)
    .visible(false)
    .build()
    .map_err(|err| format!("创建松鼠伴随小窗失败: {err}"))?;

    #[cfg(target_os = "windows")]
    attach_owner_to_main(&window, main);

    #[cfg(not(target_os = "windows"))]
    let _ = main;

    Ok(window)
}

fn emit_mode<R: Runtime>(app: &AppHandle<R>, payload: &PerchModePayload) {
    if let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = main.emit(MASCOT_PERCH_MODE_EVENT, payload);
    }
}

pub fn hide_perch_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MASCOT_PERCH_WINDOW_LABEL) {
        let _ = window.hide();
    }
}

pub fn close_perch_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window(MASCOT_PERCH_WINDOW_LABEL) {
        let _ = window.destroy();
    }
}

pub fn sync_with_main_window<R: Runtime>(app: &AppHandle<R>) -> PerchModePayload {
    let state = read_state();
    let Some(main) = app.get_webview_window(MAIN_WINDOW_LABEL) else {
        hide_perch_window(app);
        return PerchModePayload {
            mode: "hidden".to_string(),
            anchor_right_px: PERCH_RIGHT_INSET_LOGICAL,
        };
    };

    let main_visible = main.is_visible().unwrap_or(false);
    let main_minimized = main.is_minimized().unwrap_or(false);
    let main_maximized = main.is_maximized().unwrap_or(false);
    let main_pos = main.outer_position().unwrap_or(PhysicalPosition::new(0, 0));
    let main_size = main.outer_size().unwrap_or(PhysicalSize::new(1280, 800));
    let scale = main.scale_factor().unwrap_or(1.0);
    let work_area_top = main
        .current_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor.work_area().position.y)
        .unwrap_or(0);

    let placement = compute_perch_placement(
        state.enabled,
        state.suppressed,
        main_visible,
        main_minimized,
        main_maximized,
        main_pos,
        main_size,
        work_area_top,
        scale,
        state.right_inset_logical,
    );

    let payload = match placement {
        PerchPlacement::Hidden => {
            hide_perch_window(app);
            PerchModePayload {
                mode: "hidden".to_string(),
                anchor_right_px: PERCH_RIGHT_INSET_LOGICAL,
            }
        }
        PerchPlacement::Docked => {
            hide_perch_window(app);
            PerchModePayload {
                mode: "docked".to_string(),
                anchor_right_px: PERCH_RIGHT_INSET_LOGICAL,
            }
        }
        PerchPlacement::Perched {
            position,
            anchor_right_px,
        } => match ensure_perch_window(app, &main) {
            Ok(perch) => {
                let _ = perch.set_size(LogicalSize::new(PERCH_SIZE_LOGICAL, PERCH_SIZE_LOGICAL));
                let _ = perch.set_position(position);
                if !perch.is_visible().unwrap_or(false) {
                    let _ = perch.show();
                }
                PerchModePayload {
                    mode: "perched".to_string(),
                    anchor_right_px,
                }
            }
            Err(err) => {
                logger::log_warn(&format!("[MascotPerch] 降级回顶栏显示: {err}"));
                PerchModePayload {
                    mode: "docked".to_string(),
                    anchor_right_px: PERCH_RIGHT_INSET_LOGICAL,
                }
            }
        },
    };

    emit_mode(app, &payload);
    payload
}

#[tauri::command]
pub fn sync_mascot_perch(
    app: AppHandle,
    enabled: bool,
    suppressed: bool,
    right_inset_px: Option<f64>,
) -> Result<PerchModePayload, String> {
    write_state(enabled, suppressed, right_inset_px);
    Ok(sync_with_main_window(&app))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_perched_position_resting_on_titlebar_bottom() {
        let placement = compute_perch_placement(
            true,
            false,
            true,
            false,
            false,
            PhysicalPosition::new(200, 240),
            PhysicalSize::new(1280, 800),
            0,
            1.0,
            250.0,
        );
        match placement {
            PerchPlacement::Perched {
                position,
                anchor_right_px,
            } => {
                assert_eq!(position.x, 200 + 1280 - (250 + 104));
                assert_eq!(position.y, 240 - (104 - 42 - 10));
                assert!((anchor_right_px - 302.0).abs() < 0.01);
            }
            other => panic!("expected Perched, got {other:?}"),
        }
    }

    #[test]
    fn docks_when_maximized_or_too_close_to_top() {
        assert_eq!(
            compute_perch_placement(
                true,
                false,
                true,
                false,
                true,
                PhysicalPosition::new(0, 200),
                PhysicalSize::new(1920, 1080),
                0,
                1.0,
                250.0,
            ),
            PerchPlacement::Docked
        );

        assert_eq!(
            compute_perch_placement(
                true,
                false,
                true,
                false,
                false,
                PhysicalPosition::new(100, 20),
                PhysicalSize::new(1280, 800),
                0,
                1.0,
                250.0,
            ),
            PerchPlacement::Docked
        );
    }

    #[test]
    fn hides_when_disabled_suppressed_or_minimized() {
        let cases = [
            (false, false, true, false),
            (true, true, true, false),
            (true, false, false, false),
            (true, false, true, true),
        ];
        for (enabled, suppressed, visible, minimized) in cases {
            assert_eq!(
                compute_perch_placement(
                    enabled,
                    suppressed,
                    visible,
                    minimized,
                    false,
                    PhysicalPosition::new(200, 240),
                    PhysicalSize::new(1280, 800),
                    0,
                    1.0,
                    250.0,
                ),
                PerchPlacement::Hidden
            );
        }
    }
}
