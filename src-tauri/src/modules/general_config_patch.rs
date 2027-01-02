//! 通用设置的可修改字段、输入校验和联动规则。命令层负责加锁、落盘及通知窗口。
use crate::modules::{
    self,
    config::{self, UserConfig},
};
use serde_json::{Map as JsonMap, Value as JsonValue};

const DEFAULT_UI_SCALE: f64 = 1.0;
const MIN_UI_SCALE: f64 = 0.3;
const MAX_UI_SCALE: f64 = 2.0;
const MAX_STARTUP_WAKEUP_DELAY_SECONDS: i32 = 24 * 60 * 60;
const AUTO_SWITCH_ACCOUNT_SCOPE_ALL: &str = "all_accounts";
const AUTO_SWITCH_ACCOUNT_SCOPE_SELECTED: &str = "selected_accounts";

fn sanitize_ui_scale(raw: f64) -> f64 {
    if !raw.is_finite() {
        return DEFAULT_UI_SCALE;
    }
    raw.clamp(MIN_UI_SCALE, MAX_UI_SCALE)
}

pub(crate) fn sanitize_startup_wakeup_delay_seconds(raw: i32) -> i32 {
    raw.clamp(0, MAX_STARTUP_WAKEUP_DELAY_SECONDS)
}

fn normalize_auto_switch_account_scope_mode(raw: &str) -> String {
    if raw.trim().to_lowercase() == AUTO_SWITCH_ACCOUNT_SCOPE_SELECTED {
        AUTO_SWITCH_ACCOUNT_SCOPE_SELECTED.to_string()
    } else {
        AUTO_SWITCH_ACCOUNT_SCOPE_ALL.to_string()
    }
}

fn normalize_auto_switch_selected_account_ids(raw: &[String]) -> Vec<String> {
    let mut result = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for item in raw {
        let normalized = item.trim().to_string();
        if normalized.is_empty() || !seen.insert(normalized.clone()) {
            continue;
        }
        result.push(normalized);
    }
    result
}

fn apply_codex_quota_alert_thresholds(
    config: &mut UserConfig,
    threshold: Option<i32>,
    primary_threshold: Option<i32>,
    secondary_threshold: Option<i32>,
) {
    let inherited_threshold = threshold.and_then(|value| {
        let changed = config.codex_quota_alert_threshold != value;
        config.codex_quota_alert_threshold = value;
        changed.then_some(value)
    });

    if let Some(value) = primary_threshold.or(inherited_threshold) {
        config.codex_quota_alert_primary_threshold = value;
    }
    if let Some(value) = secondary_threshold.or(inherited_threshold) {
        config.codex_quota_alert_secondary_threshold = value;
    }
}

fn is_general_config_patch_field(key: &str) -> bool {
    matches!(
        key,
        "language"
            | "default_terminal"
            | "theme"
            | "theme_color"
            | "external_network_enabled"
            | "webdav_allowed_domains"
            | "reduced_motion_enabled"
            | "ui_scale"
            | "auto_refresh_minutes"
            | "codex_auto_refresh_minutes"
            | "codex_auto_refresh_plan_types"
            | "codex_sync_wsl"
            | "codex_app_ui_injection_enabled"
            | "codex_app_api_quota_compat_enabled"
            | "codex_app_native_predictions_enabled"
            | "codex_wsl_config_dir"
            | "gemini_desktop_auto_refresh_minutes"
            | "zed_auto_refresh_minutes"
            | "ghcp_auto_refresh_minutes"
            | "windsurf_auto_refresh_minutes"
            | "kiro_auto_refresh_minutes"
            | "cursor_auto_refresh_minutes"
            | "grok_auto_refresh_minutes"
            | "grok_sync_official_auth_on_switch"
            | "grok_opencode_sync_on_switch"
            | "grok_opencode_auth_overwrite_on_switch"
            | "claude_auto_refresh_minutes"
            | "codebuddy_auto_refresh_minutes"
            | "codebuddy_cn_auto_refresh_minutes"
            | "workbuddy_auto_refresh_minutes"
            | "workbuddy_ai_auto_refresh_minutes"
            | "minimax_code_auto_refresh_minutes"
            | "qoder_auto_refresh_minutes"
            | "qoder_cn_auto_refresh_minutes"
            | "zcode_auto_refresh_minutes"
            | "t3code_auto_refresh_minutes"
            | "t3code_app_ui_injection_enabled"
            | "trae_auto_refresh_minutes"
            | "trae_solo_auto_refresh_minutes"
            | "trae_cn_auto_refresh_minutes"
            | "trae_solo_cn_auto_refresh_minutes"
            | "close_behavior"
            | "minimize_behavior"
            | "hide_dock_icon"
            | "show_tray_icon"
            | "tray_icon_style"
            | "menu_bar_left_click_opens_main_window"
            | "menu_bar_quota_enabled"
            | "menu_bar_quota_layout"
            | "menu_bar_show_account_prefix"
            | "menu_bar_quota_platform"
            | "menu_bar_antigravity_metric"
            | "floating_card_show_on_startup"
            | "startup_minimized"
            | "remember_main_window_state"
            | "startup_page"
            | "floating_card_always_on_top"
            | "floating_card_minimal"
            | "floating_card_background_opacity"
            | "app_auto_launch_enabled"
            | "token_keeper_enabled"
            | "auto_import_from_local_enabled"
            | "antigravity_startup_wakeup_enabled"
            | "antigravity_startup_wakeup_delay_seconds"
            | "codex_startup_wakeup_enabled"
            | "codex_startup_wakeup_delay_seconds"
            | "floating_card_confirm_on_close"
            | "opencode_app_path"
            | "antigravity_app_path"
            | "antigravity_legacy_app_path"
            | "codex_app_path"
            | "codex_oauth_app_version"
            | "claude_app_path"
            | "claude_app_scan_roots"
            | "claude_share_code_sessions_on_switch"
            | "codex_specified_app_path"
            | "zed_app_path"
            | "vscode_app_path"
            | "windsurf_app_path"
            | "kiro_app_path"
            | "cursor_app_path"
            | "codebuddy_app_path"
            | "codebuddy_share_sessions_on_switch"
            | "codebuddy_cn_app_path"
            | "codebuddy_cn_share_sessions_on_switch"
            | "qoder_app_path"
            | "qoder_cn_app_path"
            | "zcode_app_path"
            | "t3code_app_path"
            | "orca_app_path"
            | "trae_app_path"
            | "trae_solo_app_path"
            | "trae_cn_app_path"
            | "trae_solo_cn_app_path"
            | "trae_share_sessions_on_switch"
            | "trae_solo_share_sessions_on_switch"
            | "trae_cn_share_sessions_on_switch"
            | "trae_solo_cn_share_sessions_on_switch"
            | "trae_app_scan_roots"
            | "trae_solo_app_scan_roots"
            | "trae_cn_app_scan_roots"
            | "trae_solo_cn_app_scan_roots"
            | "workbuddy_app_path"
            | "minimax_code_app_path"
            | "minimax_code_region"
            | "workbuddy_share_sessions_on_switch"
            | "workbuddy_ai_share_sessions_on_switch"
            | "opencode_sync_on_switch"
            | "opencode_auth_overwrite_on_switch"
            | "ghcp_opencode_sync_on_switch"
            | "ghcp_opencode_auth_overwrite_on_switch"
            | "ghcp_launch_on_switch"
            | "openclaw_auth_overwrite_on_switch"
            | "hermes_auth_overwrite_on_switch"
            | "codex_launch_on_switch"
            | "codex_automatic_session_repair"
            | "codex_cli_auto_refresh_on_switch"
            | "codex_auto_restore_takeover_on_launch"
            | "antigravity_launch_on_switch"
            | "antigravity_desktop_chinese_enabled"
            | "antigravity_desktop_layout"
            | "antigravity_desktop_permission"
            | "antigravity_desktop_quota_capsule_enabled"
            | "codex_restart_specified_app_on_switch"
            | "codex_local_access_entry_visible"
            | "codex_hide_relay_quota"
            | "top_right_ad_visible"
            | "antigravity_dual_switch_no_restart_enabled"
            | "antigravity_powertools_auto_sync"
            | "auto_switch_enabled"
            | "auto_switch_weekly_reset_first"
            | "auto_switch_threshold"
            | "auto_switch_claude_enabled"
            | "auto_switch_claude_threshold"
            | "auto_switch_antigravity_enabled"
            | "auto_switch_antigravity_threshold"
            | "auto_switch_credits_enabled"
            | "auto_switch_credits_threshold"
            | "auto_switch_window_thresholds_enabled"
            | "auto_switch_five_hour_threshold"
            | "auto_switch_weekly_threshold"
            | "auto_switch_scope_mode"
            | "auto_switch_selected_group_ids"
            | "auto_switch_account_scope_mode"
            | "auto_switch_selected_account_ids"
            | "codex_auto_switch_enabled"
            | "codex_auto_switch_while_running"
            | "codex_auto_switch_order"
            | "codex_auto_switch_primary_threshold"
            | "codex_auto_switch_secondary_threshold"
            | "codex_auto_switch_account_scope_mode"
            | "codex_auto_switch_selected_account_ids"
            | "quota_alert_enabled"
            | "quota_alert_threshold"
            | "codex_quota_alert_enabled"
            | "codex_quota_alert_threshold"
            | "zed_quota_alert_enabled"
            | "zed_quota_alert_threshold"
            | "codex_quota_alert_primary_threshold"
            | "codex_quota_alert_secondary_threshold"
            | "ghcp_quota_alert_enabled"
            | "ghcp_quota_alert_threshold"
            | "windsurf_quota_alert_enabled"
            | "windsurf_quota_alert_threshold"
            | "kiro_quota_alert_enabled"
            | "kiro_quota_alert_threshold"
            | "cursor_quota_alert_enabled"
            | "cursor_quota_alert_threshold"
            | "grok_quota_alert_enabled"
            | "grok_quota_alert_threshold"
            | "claude_quota_alert_enabled"
            | "claude_quota_alert_threshold"
            | "claude_quota_display_remaining"
            | "codebuddy_quota_alert_enabled"
            | "codebuddy_quota_alert_threshold"
            | "codebuddy_cn_quota_alert_enabled"
            | "codebuddy_cn_quota_alert_threshold"
            | "qoder_quota_alert_enabled"
            | "qoder_quota_alert_threshold"
            | "qoder_cn_quota_alert_enabled"
            | "qoder_cn_quota_alert_threshold"
            | "trae_quota_alert_enabled"
            | "trae_quota_alert_threshold"
            | "trae_solo_quota_alert_enabled"
            | "trae_solo_quota_alert_threshold"
            | "trae_cn_quota_alert_enabled"
            | "trae_cn_quota_alert_threshold"
            | "trae_solo_cn_quota_alert_enabled"
            | "trae_solo_cn_quota_alert_threshold"
            | "workbuddy_quota_alert_enabled"
            | "workbuddy_ai_quota_alert_enabled"
            | "workbuddy_quota_alert_threshold"
            | "workbuddy_ai_quota_alert_threshold"
            | "minimax_code_quota_alert_enabled"
            | "minimax_code_quota_alert_threshold"
    )
}

fn json_i32(updates: &JsonMap<String, JsonValue>, key: &str) -> Result<Option<i32>, String> {
    let Some(value) = updates.get(key) else {
        return Ok(None);
    };
    let value = value
        .as_i64()
        .and_then(|value| i32::try_from(value).ok())
        .ok_or_else(|| format!("配置字段 {} 必须为整数", key))?;
    Ok(Some(value))
}

/// 先在候选副本上完成整批校验。即使最后一项失败，也不能写入前面的字段。
pub(crate) fn apply_general_config_updates(
    current: &mut UserConfig,
    updates: &JsonMap<String, JsonValue>,
) -> Result<(), String> {
    for key in updates.keys() {
        if !is_general_config_patch_field(key) {
            return Err(format!("不支持的通用配置字段: {}", key));
        }
    }

    let mut value = serde_json::to_value(&*current)
        .map_err(|error| format!("序列化当前通用配置失败: {}", error))?;
    let object = value
        .as_object_mut()
        .ok_or_else(|| "当前通用配置结构无效".to_string())?;
    for (key, value) in updates {
        object.insert(key.clone(), value.clone());
    }
    let mut next: UserConfig = serde_json::from_value(value)
        .map_err(|error| format!("通用配置字段类型无效: {}", error))?;
    next.auto_switch_claude_threshold = next
        .auto_switch_claude_threshold
        .map(|value| value.clamp(0, 100));
    next.auto_switch_antigravity_threshold = next
        .auto_switch_antigravity_threshold
        .map(|value| value.clamp(0, 100));

    if updates.contains_key("language") {
        next.language = next.language.to_lowercase();
    }
    if updates.contains_key("ui_scale") {
        next.ui_scale = sanitize_ui_scale(next.ui_scale);
    }
    if updates.contains_key("antigravity_startup_wakeup_delay_seconds") {
        next.antigravity_startup_wakeup_delay_seconds =
            sanitize_startup_wakeup_delay_seconds(next.antigravity_startup_wakeup_delay_seconds);
    }
    if updates.contains_key("codex_startup_wakeup_delay_seconds") {
        next.codex_startup_wakeup_delay_seconds =
            sanitize_startup_wakeup_delay_seconds(next.codex_startup_wakeup_delay_seconds);
    }
    if updates.contains_key("startup_page") {
        next.startup_page = config::normalize_startup_page(&next.startup_page);
    }
    if updates.contains_key("minimax_code_region") {
        next.minimax_code_region = config::normalize_minimax_code_region(&next.minimax_code_region);
    }
    if updates.contains_key("floating_card_background_opacity") {
        next.floating_card_background_opacity = config::normalize_floating_card_background_opacity(
            next.floating_card_background_opacity,
        );
    }
    if updates.contains_key("theme_color") {
        next.theme_color = config::normalize_theme_color(&next.theme_color);
    }
    if updates.contains_key("menu_bar_quota_layout") {
        next.menu_bar_quota_layout = match next.menu_bar_quota_layout.trim() {
            "stacked" => "stacked",
            _ => "horizontal",
        }
        .to_string();
    }
    if updates.contains_key("menu_bar_quota_platform") {
        let platform = next.menu_bar_quota_platform.trim();
        next.menu_bar_quota_platform = if platform == config::MENU_BAR_QUOTA_CLAUDE_CLI {
            platform.to_string()
        } else {
            modules::tray::PlatformId::from_str(platform)
                .map(|value| value.as_str().to_string())
                .unwrap_or_else(|| "codex".to_string())
        };
    }
    if updates.contains_key("menu_bar_antigravity_metric") {
        next.menu_bar_antigravity_metric = next.menu_bar_antigravity_metric.trim().to_string();
    }
    if updates.contains_key("webdav_allowed_domains") {
        next.webdav_allowed_domains = next
            .webdav_allowed_domains
            .split(',')
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(",");
    }

    macro_rules! trim_string_field {
        ($key:literal, $field:ident) => {
            if updates.contains_key($key) {
                next.$field = next.$field.trim().to_string();
            }
        };
    }
    macro_rules! normalize_app_path_field {
        ($key:literal, $field:ident) => {
            if updates.contains_key($key) {
                next.$field = modules::process::normalize_windows_user_facing_path(&next.$field);
            }
        };
    }
    normalize_app_path_field!("opencode_app_path", opencode_app_path);
    normalize_app_path_field!("antigravity_app_path", antigravity_app_path);
    normalize_app_path_field!("antigravity_legacy_app_path", antigravity_legacy_app_path);
    normalize_app_path_field!("codex_app_path", codex_app_path);
    trim_string_field!("codex_oauth_app_version", codex_oauth_app_version);
    normalize_app_path_field!("claude_app_path", claude_app_path);
    trim_string_field!("claude_app_scan_roots", claude_app_scan_roots);
    normalize_app_path_field!("codex_specified_app_path", codex_specified_app_path);
    normalize_app_path_field!("zed_app_path", zed_app_path);
    normalize_app_path_field!("vscode_app_path", vscode_app_path);
    normalize_app_path_field!("windsurf_app_path", windsurf_app_path);
    normalize_app_path_field!("kiro_app_path", kiro_app_path);
    normalize_app_path_field!("cursor_app_path", cursor_app_path);
    normalize_app_path_field!("codebuddy_app_path", codebuddy_app_path);
    normalize_app_path_field!("codebuddy_cn_app_path", codebuddy_cn_app_path);
    normalize_app_path_field!("qoder_app_path", qoder_app_path);
    normalize_app_path_field!("qoder_cn_app_path", qoder_cn_app_path);
    normalize_app_path_field!("zcode_app_path", zcode_app_path);
    normalize_app_path_field!("t3code_app_path", t3code_app_path);
    normalize_app_path_field!("orca_app_path", orca_app_path);
    normalize_app_path_field!("trae_app_path", trae_app_path);
    normalize_app_path_field!("trae_solo_app_path", trae_solo_app_path);
    normalize_app_path_field!("trae_cn_app_path", trae_cn_app_path);
    normalize_app_path_field!("trae_solo_cn_app_path", trae_solo_cn_app_path);
    trim_string_field!("trae_app_scan_roots", trae_app_scan_roots);
    trim_string_field!("trae_solo_app_scan_roots", trae_solo_app_scan_roots);
    trim_string_field!("trae_cn_app_scan_roots", trae_cn_app_scan_roots);
    trim_string_field!("trae_solo_cn_app_scan_roots", trae_solo_cn_app_scan_roots);
    normalize_app_path_field!("workbuddy_app_path", workbuddy_app_path);
    #[cfg(target_os = "windows")]
    if updates.contains_key("workbuddy_app_path")
        && next.workbuddy_app_path != current.workbuddy_app_path
    {
        modules::process::validate_workbuddy_app_path(std::path::Path::new(
            &next.workbuddy_app_path,
        ))
        .map_err(|error| {
            modules::process::format_workbuddy_app_path_error(error, &next.language)
        })?;
    }
    normalize_app_path_field!("minimax_code_app_path", minimax_code_app_path);

    if updates.contains_key("auto_switch_scope_mode") {
        let normalized = next.auto_switch_scope_mode.trim();
        next.auto_switch_scope_mode = if normalized.is_empty() {
            current.auto_switch_scope_mode.clone()
        } else {
            normalized.to_string()
        };
    }
    if updates.contains_key("auto_switch_account_scope_mode") {
        next.auto_switch_account_scope_mode =
            normalize_auto_switch_account_scope_mode(&next.auto_switch_account_scope_mode);
    }
    if updates.contains_key("auto_switch_selected_account_ids") {
        next.auto_switch_selected_account_ids =
            normalize_auto_switch_selected_account_ids(&next.auto_switch_selected_account_ids);
    }
    if updates.contains_key("codex_auto_switch_account_scope_mode") {
        next.codex_auto_switch_account_scope_mode =
            normalize_auto_switch_account_scope_mode(&next.codex_auto_switch_account_scope_mode);
    }
    if updates.contains_key("codex_auto_switch_selected_account_ids") {
        next.codex_auto_switch_selected_account_ids = normalize_auto_switch_selected_account_ids(
            &next.codex_auto_switch_selected_account_ids,
        );
    }

    if updates.contains_key("opencode_sync_on_switch")
        || updates.contains_key("opencode_auth_overwrite_on_switch")
    {
        next.opencode_sync_on_switch =
            next.opencode_auth_overwrite_on_switch && next.opencode_sync_on_switch;
    }
    if updates.contains_key("ghcp_opencode_sync_on_switch")
        || updates.contains_key("ghcp_opencode_auth_overwrite_on_switch")
    {
        next.ghcp_opencode_sync_on_switch =
            next.ghcp_opencode_auth_overwrite_on_switch && next.ghcp_opencode_sync_on_switch;
    }
    if updates.contains_key("grok_opencode_sync_on_switch")
        || updates.contains_key("grok_opencode_auth_overwrite_on_switch")
    {
        next.grok_opencode_sync_on_switch =
            next.grok_opencode_auth_overwrite_on_switch && next.grok_opencode_sync_on_switch;
    }

    let codex_threshold = json_i32(updates, "codex_quota_alert_threshold")?;
    let codex_primary = json_i32(updates, "codex_quota_alert_primary_threshold")?;
    let codex_secondary = json_i32(updates, "codex_quota_alert_secondary_threshold")?;
    let mut thresholds = current.clone();
    apply_codex_quota_alert_thresholds(
        &mut thresholds,
        codex_threshold,
        codex_primary,
        codex_secondary,
    );
    next.codex_quota_alert_threshold = thresholds.codex_quota_alert_threshold;
    next.codex_quota_alert_primary_threshold = thresholds.codex_quota_alert_primary_threshold;
    next.codex_quota_alert_secondary_threshold = thresholds.codex_quota_alert_secondary_threshold;

    *current = next;
    Ok(())
}

#[test]
fn codex_auto_switch_while_running_is_opt_in_and_patchable() {
    let key = "codex_auto_switch_while_running";
    let mut saved = serde_json::to_value(UserConfig::default()).unwrap();
    assert_eq!(
        saved.as_object_mut().unwrap().remove(key),
        Some(false.into())
    );
    saved["codex_auto_switch_enabled"] = true.into();
    let mut config: UserConfig = serde_json::from_value(saved).unwrap();
    assert!(!config.codex_auto_switch_while_running);
    for enabled in [true, false] {
        let updates = JsonMap::from_iter([(key.to_owned(), enabled.into())]);
        apply_general_config_updates(&mut config, &updates).unwrap();
        assert_eq!(config.codex_auto_switch_while_running, enabled);
        assert!(config.codex_auto_switch_enabled);
        config.codex_launch_on_switch = false;
        assert!(!config.allows_codex_active_switch());
        config.codex_launch_on_switch = true;
        assert_eq!(config.allows_codex_active_switch(), enabled);
        config.codex_auto_switch_enabled = false;
        assert!(!config.allows_codex_active_switch());
        config.codex_auto_switch_enabled = true;
    }
}

#[cfg(test)]
mod antigravity_quota_query_tests {
    use super::*;

    #[test]
    fn retired_agy_setting_is_ignored_on_load_and_cannot_be_updated() {
        for key in ["antigravity_quota_use_agy", "antigravity_quota_agy_only"] {
            let mut saved = serde_json::to_value(UserConfig::default()).unwrap();
            saved["auto_refresh_minutes"] = 9.into();
            for enabled in [true, false] {
                saved[key] = enabled.into();
                let mut config: UserConfig = serde_json::from_value(saved.clone()).unwrap();
                assert_eq!(config.auto_refresh_minutes, 9);
                assert!(serde_json::to_value(&config).unwrap().get(key).is_none());

                let updates = JsonMap::from_iter([(key.to_owned(), enabled.into())]);
                assert!(apply_general_config_updates(&mut config, &updates).is_err());
            }
        }
    }
}

#[test]
fn codex_switch_order_round_trips_without_enabling_automatic_switching() {
    let key = "codex_auto_switch_order";
    let mut raw = serde_json::to_value(UserConfig::default()).unwrap();
    raw.as_object_mut().unwrap().remove(key);
    let mut cfg: UserConfig = serde_json::from_value(raw).unwrap();
    assert!(cfg.codex_auto_switch_order.rules.is_empty());
    let order = serde_json::json!({
        "rules":["expiry","reset_credit","plan","remaining"],
        "plans":["team","pro"],
        "reset_credit_preference":"without_credit_first"
    });
    let patch = JsonMap::from_iter([(key.to_owned(), order.clone())]);
    apply_general_config_updates(&mut cfg, &patch).unwrap();
    let saved = serde_json::to_value(&cfg).unwrap();
    assert_eq!(saved[key], order);
    let loaded: UserConfig = serde_json::from_value(saved).unwrap();
    assert_eq!(loaded.codex_auto_switch_order, cfg.codex_auto_switch_order);
    assert!(!loaded.codex_auto_switch_enabled);

    for preference in ["with_credit_first", "without_credit_first"] {
        let raw = serde_json::json!({
            "rules": ["reset_credit"],
            "plans": [],
            "reset_credit_preference": preference,
        });
        let parsed: config::CodexSwitchOrder = serde_json::from_value(raw.clone()).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), raw);
    }
    let parsed: config::CodexSwitchOrder = serde_json::from_value(serde_json::json!({
        "rules": ["reset_credit"],
        "plans": [],
    }))
    .unwrap();
    assert_eq!(parsed.reset_credit_preference, None);
    assert_eq!(
        serde_json::to_value(parsed).unwrap(),
        serde_json::json!({
            "rules": ["reset_credit"],
            "plans": [],
        })
    );
}

#[test]
fn workbuddy_ai_settings_are_independent_on_upgrade_and_patch() {
    let mut raw = serde_json::to_value(UserConfig::default()).unwrap();
    for suffix in [
        "auto_refresh_minutes",
        "quota_alert_enabled",
        "quota_alert_threshold",
    ] {
        raw.as_object_mut()
            .unwrap()
            .remove(&format!("workbuddy_ai_{suffix}"));
    }
    raw["workbuddy_auto_refresh_minutes"] = 77.into();
    raw["workbuddy_quota_alert_threshold"] = 35.into();
    raw["workbuddy_quota_alert_enabled"] = true.into();
    raw["workbuddy_ai_app_path"] = "international".into();
    raw["workbuddy_ai_share_sessions_on_switch"] = false.into();
    let mut cfg: UserConfig = serde_json::from_value(raw).unwrap();
    assert_eq!(cfg.workbuddy_ai_auto_refresh_minutes, 10);
    assert_eq!(cfg.workbuddy_ai_quota_alert_threshold, 20);
    assert!(!cfg.workbuddy_ai_quota_alert_enabled);
    let updates = JsonMap::from_iter([
        ("workbuddy_ai_auto_refresh_minutes".into(), 10080.into()),
        ("workbuddy_ai_quota_alert_threshold".into(), 12.into()),
        ("workbuddy_ai_quota_alert_enabled".into(), true.into()),
    ]);
    apply_general_config_updates(&mut cfg, &updates).unwrap();
    assert_eq!(cfg.workbuddy_auto_refresh_minutes, 77);
    assert_eq!(cfg.workbuddy_quota_alert_threshold, 35);
    assert!(cfg.workbuddy_quota_alert_enabled);
    apply_general_config_updates(
        &mut cfg,
        &JsonMap::from_iter([
            ("workbuddy_auto_refresh_minutes".into(), (-1).into()),
            ("workbuddy_quota_alert_enabled".into(), false.into()),
        ]),
    )
    .unwrap();
    assert_eq!(cfg.workbuddy_ai_auto_refresh_minutes, 10080);
    assert_eq!(cfg.workbuddy_ai_quota_alert_threshold, 12);
    assert!(cfg.workbuddy_ai_quota_alert_enabled);
    assert_eq!(cfg.workbuddy_ai_app_path, "international");
    assert!(!cfg.workbuddy_ai_share_sessions_on_switch);
}

#[test]
fn invalid_field_or_type_does_not_partially_apply_changes() {
    let mut cfg = UserConfig::default();
    let before = serde_json::to_value(&cfg).unwrap();
    for patch in [
        serde_json::json!({"language":"en","unknown_config_key":true}),
        serde_json::json!({"language":"en","ui_scale":"bad"}),
    ] {
        assert!(apply_general_config_updates(&mut cfg, patch.as_object().unwrap()).is_err());
        assert_eq!(serde_json::to_value(&cfg).unwrap(), before);
    }
}
#[test]
fn selected_accounts_keep_first_seen_order_and_limits_are_bounded() {
    assert_eq!(
        normalize_auto_switch_selected_account_ids(&[
            " b ".into(),
            "a".into(),
            "".into(),
            "b".into()
        ]),
        ["b", "a"]
    );
    assert_eq!(sanitize_ui_scale(f64::NAN), DEFAULT_UI_SCALE);
    assert_eq!(sanitize_ui_scale(100.0), MAX_UI_SCALE);
    assert_eq!(sanitize_startup_wakeup_delay_seconds(-1), 0);
    assert_eq!(
        sanitize_startup_wakeup_delay_seconds(i32::MAX),
        24 * 60 * 60
    );
}
