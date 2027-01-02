import type { CodexAutomaticSessionRepair } from '../types/codex';
import type { CodexSwitchOrder } from './codex/CodexSwitchRules';
import type { AntigravityDesktopSettings } from './antigravity/AntigravityDesktopSettings';
import { antigravityAppPathTarget, type AntigravityRuntimeTarget } from '../utils/antigravityRuntimeTarget';

// 只声明快捷设置所读写的后端字段。路径显示、自动检测和手工保存共用一份映射。
export interface GeneralConfig extends AntigravityDesktopSettings {
  language: string;
  theme: string;
  ui_scale: number;
  auto_refresh_minutes: number;
  codex_auto_refresh_minutes: number;
  codex_auto_refresh_plan_types?: string[];
  claude_auto_refresh_minutes: number;
  codex_sync_wsl: boolean;
  codex_app_ui_injection_enabled?: boolean;
  codex_oauth_app_version?: string;
  codex_wsl_config_dir: string;
  ghcp_auto_refresh_minutes: number;
  windsurf_auto_refresh_minutes: number;
  kiro_auto_refresh_minutes: number;
  cursor_auto_refresh_minutes: number;
  grok_auto_refresh_minutes: number;
  grok_sync_official_auth_on_switch: boolean;
  grok_opencode_sync_on_switch?: boolean;
  grok_opencode_auth_overwrite_on_switch?: boolean;
  codebuddy_auto_refresh_minutes: number;
  codebuddy_cn_auto_refresh_minutes: number;
  qoder_auto_refresh_minutes: number;
  qoder_cn_auto_refresh_minutes: number;
  zcode_auto_refresh_minutes: number;
  t3code_auto_refresh_minutes: number;
  t3code_app_ui_injection_enabled?: boolean;
  trae_auto_refresh_minutes: number;
  trae_solo_auto_refresh_minutes: number;
  trae_cn_auto_refresh_minutes: number;
  trae_solo_cn_auto_refresh_minutes: number;
  workbuddy_auto_refresh_minutes: number;
  workbuddy_ai_auto_refresh_minutes: number;
  minimax_code_auto_refresh_minutes: number;
  zed_auto_refresh_minutes: number;
  close_behavior: string;
  minimize_behavior?: 'dock_and_tray' | 'tray_only';
  hide_dock_icon?: boolean;
  show_tray_icon?: boolean;
  tray_icon_style?: 'template' | 'color';
  menu_bar_left_click_opens_main_window?: boolean;
  menu_bar_antigravity_metric?: string;
  opencode_app_path: string;
  antigravity_app_path: string;
  antigravity_legacy_app_path: string;
  codex_app_path: string;
  claude_app_path: string;
  claude_app_scan_roots: string;
  codex_specified_app_path: string;
  vscode_app_path: string;
  windsurf_app_path: string;
  kiro_app_path: string;
  cursor_app_path: string;
  codebuddy_app_path: string;
  codebuddy_share_sessions_on_switch: boolean;
  codebuddy_cn_app_path: string;
  codebuddy_cn_share_sessions_on_switch: boolean;
  qoder_app_path: string;
  qoder_cn_app_path: string;
  zcode_app_path: string;
  t3code_app_path: string;
  orca_app_path: string;
  trae_app_path: string;
  trae_solo_app_path: string;
  trae_cn_app_path: string;
  trae_solo_cn_app_path: string;
  trae_share_sessions_on_switch: boolean;
  trae_solo_share_sessions_on_switch: boolean;
  trae_cn_share_sessions_on_switch: boolean;
  trae_solo_cn_share_sessions_on_switch: boolean;
  trae_app_scan_roots: string;
  trae_solo_app_scan_roots: string;
  trae_cn_app_scan_roots: string;
  trae_solo_cn_app_scan_roots: string;
  workbuddy_app_path: string;
  workbuddy_share_sessions_on_switch: boolean;
  workbuddy_ai_share_sessions_on_switch: boolean;
  minimax_code_app_path: string;
  zed_app_path: string;
  opencode_sync_on_switch: boolean;
  opencode_auth_overwrite_on_switch: boolean;
  ghcp_opencode_sync_on_switch: boolean;
  ghcp_opencode_auth_overwrite_on_switch: boolean;
  ghcp_launch_on_switch: boolean;
  openclaw_auth_overwrite_on_switch: boolean;
  hermes_auth_overwrite_on_switch?: boolean;
  codex_launch_on_switch: boolean;
  codex_cli_auto_refresh_on_switch?: boolean;
  codex_automatic_session_repair?: CodexAutomaticSessionRepair;
  codex_auto_restore_takeover_on_launch: boolean;
  antigravity_launch_on_switch: boolean;
  codex_restart_specified_app_on_switch: boolean;
  codex_local_access_entry_visible: boolean;
  codex_hide_relay_quota?: boolean;
  antigravity_dual_switch_no_restart_enabled: boolean;
  antigravity_powertools_auto_sync?: boolean;
  auto_switch_claude_enabled?: boolean;
  auto_switch_claude_threshold?: number | null;
  auto_switch_antigravity_enabled?: boolean;
  auto_switch_antigravity_threshold?: number | null;
  auto_switch_enabled: boolean;
  auto_switch_weekly_reset_first?: boolean;
  auto_switch_threshold: number;
  auto_switch_credits_enabled: boolean;
  auto_switch_credits_threshold: number;
  auto_switch_window_thresholds_enabled?: boolean;
  auto_switch_five_hour_threshold?: number;
  auto_switch_weekly_threshold?: number;
  auto_switch_scope_mode: string;
  auto_switch_selected_group_ids: string[];
  auto_switch_account_scope_mode?: string;
  auto_switch_selected_account_ids?: string[];
  codex_auto_switch_enabled: boolean;
  codex_auto_switch_while_running?: boolean;
  codex_auto_switch_order?: CodexSwitchOrder;
  codex_auto_switch_primary_threshold: number;
  codex_auto_switch_secondary_threshold: number;
  codex_auto_switch_account_scope_mode?: string;
  codex_auto_switch_selected_account_ids?: string[];
  quota_alert_enabled: boolean;
  quota_alert_threshold: number;
  codex_quota_alert_enabled: boolean;
  codex_quota_alert_threshold: number;
  codex_quota_alert_primary_threshold: number;
  codex_quota_alert_secondary_threshold: number;
  ghcp_quota_alert_enabled: boolean;
  ghcp_quota_alert_threshold: number;
  windsurf_quota_alert_enabled: boolean;
  windsurf_quota_alert_threshold: number;
  kiro_quota_alert_enabled: boolean;
  kiro_quota_alert_threshold: number;
  cursor_quota_alert_enabled: boolean;
  cursor_quota_alert_threshold: number;
  grok_quota_alert_enabled: boolean;
  grok_quota_alert_threshold: number;
  claude_quota_alert_enabled: boolean;
  claude_quota_alert_threshold: number;
  claude_quota_display_remaining?: boolean;
  claude_share_code_sessions_on_switch?: boolean;
  codebuddy_quota_alert_enabled: boolean;
  codebuddy_quota_alert_threshold: number;
  codebuddy_cn_quota_alert_enabled: boolean;
  codebuddy_cn_quota_alert_threshold: number;
  qoder_quota_alert_enabled: boolean;
  qoder_quota_alert_threshold: number;
  qoder_cn_quota_alert_enabled: boolean;
  qoder_cn_quota_alert_threshold: number;
  trae_quota_alert_enabled: boolean;
  trae_quota_alert_threshold: number;
  trae_solo_quota_alert_enabled: boolean;
  trae_solo_quota_alert_threshold: number;
  trae_cn_quota_alert_enabled: boolean;
  trae_cn_quota_alert_threshold: number;
  trae_solo_cn_quota_alert_enabled: boolean;
  trae_solo_cn_quota_alert_threshold: number;
  workbuddy_quota_alert_enabled: boolean;
  workbuddy_ai_quota_alert_enabled: boolean;
  workbuddy_quota_alert_threshold: number;
  workbuddy_ai_quota_alert_threshold: number;
  minimax_code_quota_alert_enabled: boolean;
  minimax_code_quota_alert_threshold: number;
  zed_quota_alert_enabled: boolean;
  zed_quota_alert_threshold: number;
}

export type QuickSettingsType = StandardQuickSettingsType | 'gemini_desktop';

export type StandardQuickSettingsType =
  | 'antigravity'
  | 'codex'
  | 'claude'
  | 'github_copilot'
  | 'windsurf'
  | 'kiro'
  | 'cursor'
  | 'grok'
  | 'codebuddy'
  | 'codebuddy_cn'
  | 'qoder'
  | 'qoder_cn'
  | 'zcode'
  | 't3code'
  | 'orca'
  | 'trae'
  | 'trae_solo'
  | 'trae_cn'
  | 'trae_solo_cn'
  | 'workbuddy'
  | 'workbuddy_ai'
  | 'minimaxcode'
  | 'zed';

export type AppPathTarget =
  | Exclude<StandardQuickSettingsType, 'github_copilot' | 'grok' | 'workbuddy_ai'>
  | 'antigravity_legacy'
  | 'vscode';

export function getAppPathKeyForTarget(target: AppPathTarget) {
  const owner = target === 'minimaxcode' ? 'minimax_code' : target;
  return `${owner}_app_path` as const satisfies keyof GeneralConfig;
}

const refreshLabels: Partial<Record<StandardQuickSettingsType, string>> = {
  codex: 'quickSettings.codexRefreshInterval',
  claude: 'quickSettings.claudeRefreshInterval',
  github_copilot: 'quickSettings.ghcpRefreshInterval',
  windsurf: 'quickSettings.windsurfRefreshInterval',
  kiro: 'quickSettings.kiroRefreshInterval',
  cursor: 'quickSettings.cursorRefreshInterval',
};

function settingsOwner(type: StandardQuickSettingsType) {
  return type === 'github_copilot' ? 'ghcp' : type === 'minimaxcode' ? 'minimax_code' : type;
}

// 快捷设置和预警弹窗必须使用同一组持久化字段。
export function quotaAlertFields(type: StandardQuickSettingsType) {
  const owner = settingsOwner(type);
  const prefix = owner === 'antigravity' || owner === 't3code' || owner === 'orca' || owner === 'zcode'
    ? '' : `${owner}_` as const;
  return {
    quotaAlertEnabledKey: `${prefix}quota_alert_enabled`,
    quotaAlertThresholdKey: `${prefix}quota_alert_threshold`,
  } as const;
}

export function quickSettingsPlatform(type: StandardQuickSettingsType, runtime: AntigravityRuntimeTarget) {
  const appTarget: AppPathTarget | undefined = type === 'antigravity'
    ? antigravityAppPathTarget(runtime)
    : type === 'github_copilot' ? 'vscode'
    : type === 'grok' || type === 'workbuddy_ai' ? undefined : type;

  // 旧配置沿用 ghcp 和 minimax_code。部分平台没有独立的预警字段。
  const owner = settingsOwner(type);
  const refreshKey = owner === 'antigravity' || owner === 'orca'
    ? 'auto_refresh_minutes' : `${owner}_auto_refresh_minutes` as const;
  return {
    appTarget, refreshKey, ...quotaAlertFields(type),
    refreshLabel: refreshLabels[type] ?? 'quickSettings.refreshInterval',
  } as const;
}
