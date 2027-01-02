import { PLATFORM_PAGE_MAP } from '../../types/platform';
import { isPageAvailable, type Page } from '../../types/navigation';
import { resolveAntigravityStartupTarget } from '../../utils/antigravityRuntimeTarget';
import type { CliPathApp } from '../../utils/cliLaunchPath';
import type { LaunchPathApp } from '../../utils/appLaunchPath';

export const ACTIVE_PAGE_STORAGE_KEY = 'agtools.active_page';
export const EXTERNAL_IMPORT_DEDUPE_WINDOW_MS = 30 * 1000;

// 侧栏、启动偏好与实际挂载共用同一份页面集合，不能恢复到已下线的空白页。
const vaultPages = new Set<Page>(['claude-cli', ...Object.values(PLATFORM_PAGE_MAP)]);
vaultPages.delete('codex-api-service');

export function isVaultPage(page: Page): boolean {
  return vaultPages.has(page);
}

export const RENDERABLE_PAGE_VALUES: readonly Page[] = [
  'dashboard', ...vaultPages, 'privacy-shield', 'extensions-hub', 'data-manager',
  'usage-forecast', 'mcp-manager', 'skills-manager', 'settings',
];

export const RENDERABLE_PAGE_SET = new Set<string>(RENDERABLE_PAGE_VALUES.filter(isPageAvailable));

export function normalizeStoredActivePage(value: string | null): Page | null {
  const normalized = value?.trim();
  if (!normalized) return null;
  if (normalized === 'codex-api-service' || normalized === 'model-providers') return 'codex';
  if (normalized === 'antigravity-usage' || normalized === 'antigravity-forecast') return 'usage-forecast';
  return RENDERABLE_PAGE_SET.has(normalized) ? (normalized as Page) : null;
}

/** 启动页偏好：`last` 表示恢复上次页面，其它为具体 Page id */
export function normalizeStartupPagePreference(value: string | null | undefined): 'last' | Page {
  if (resolveAntigravityStartupTarget(value)) return 'overview';
  const normalized = value?.trim().toLowerCase();
  if (!normalized || normalized === 'last') return 'last';
  return normalizeStoredActivePage(normalized) ?? 'last';
}

export interface GeneralConfigTheme {
  theme: string;
  theme_color?: string;
  reduced_motion_enabled: boolean;
  ui_scale?: number;
}

export interface GeneralConfigLanguage {
  language: string;
}

export interface GeneralConfig extends GeneralConfigTheme, GeneralConfigLanguage {
  opencode_app_path: string;
  antigravity_app_path: string;
  antigravity_legacy_app_path: string;
  codex_app_path: string;
  codex_launch_on_switch: boolean;
  top_right_ad_visible?: boolean;
  vscode_app_path: string;
  windsurf_app_path: string;
  kiro_app_path: string;
  cursor_app_path: string;
  claude_app_path: string;
  claude_app_scan_roots: string;
  codebuddy_app_path: string;
  codebuddy_cn_app_path: string;
  qoder_app_path: string;
  qoder_cn_app_path: string;
  trae_app_path: string;
  trae_solo_app_path: string;
  trae_cn_app_path: string;
  trae_solo_cn_app_path: string;
  trae_app_scan_roots: string;
  trae_solo_app_scan_roots: string;
  trae_cn_app_scan_roots: string;
  trae_solo_cn_app_scan_roots: string;
  workbuddy_app_path: string;
  minimax_code_app_path: string;
  workbuddy_ai_app_path: string;
  zcode_app_path: string;
  t3code_app_path: string;
  orca_app_path: string;
  minimax_code_auto_refresh_minutes: number;
  minimax_code_region: string;
  minimax_code_quota_alert_enabled: boolean;
  minimax_code_quota_alert_threshold: number;
  zed_app_path: string;
}

export type AppPathMissingDetail = {
  acpRuntime?: 'antigravity' | 'workbuddy';
  pathRuntimeTarget?: string;
  invalidWorkbuddyPath?: string;
  app: LaunchPathApp | CliPathApp;
  resume?: () => Promise<void>;
  cancel?: () => void;
  retry?:
    | { kind: 'configure' | 'cli'; runtimeTarget?: undefined }
    | { kind: 'default'; runtimeTarget?: string }
    | { kind: 'launchOnly'; runtimeTarget?: string; instanceId?: string }
    | { kind: 'instance'; instanceId?: string; runtimeTarget?: string }
    | { kind: 'switchAccount'; accountId?: string; runtimeTarget?: string; launch?: boolean }
    | {
        kind: 'codexCommand';
        command: 'switch_codex_account';
        args: Record<string, unknown>;
        runtimeTarget?: undefined;
        instanceId?: undefined;
        accountId?: undefined;
      };
};

export type AppLaunchCandidate = {
  target_type: string;
  label: string;
  target: string;
  source: string;
  supports_multi_instance: boolean;
};

export function isClaudeWindowsAppLaunchTarget(value: string): boolean {
  const trimmed = value.trim().toLowerCase();
  return trimmed.startsWith('shell:appsfolder\\') || trimmed.startsWith('shell:appsfolder/');
}

export type TraePlatformApp = 'trae' | 'trae_solo' | 'trae_cn' | 'trae_solo_cn';

export function isTraePlatformApp(app: string): app is TraePlatformApp {
  return app === 'trae' || app === 'trae_solo' || app === 'trae_cn' || app === 'trae_solo_cn';
}

export function getTraeAppPath(config: GeneralConfig, app: TraePlatformApp): string {
  switch (app) {
    case 'trae_solo':
      return config.trae_solo_app_path;
    case 'trae_cn':
      return config.trae_cn_app_path;
    case 'trae_solo_cn':
      return config.trae_solo_cn_app_path;
    case 'trae':
    default:
      return config.trae_app_path;
  }
}

export type WakeupHistoryRecord = {
  id: string;
  timestamp: number;
  triggerType: string;
  triggerSource: string;
  taskName?: string;
  accountEmail: string;
  modelId: string;
  prompt?: string;
  success: boolean;
  message?: string;
  duration?: number;
};

export type WakeupTaskResultPayload = {
  taskId: string;
  lastRunAt: number;
  records: WakeupHistoryRecord[];
};

export type QuotaAlertPayload = {
  platform?: string;
  current_account_id?: string;
  current_email?: string;
  accountId?: string;
  email?: string;
  message?: string;
  threshold?: number;
  threshold_display?: string | null;
  lowest_percentage?: number;
  low_models?: string[];
  recommended_account_id?: string | null;
  recommended_email?: string | null;
  triggered_at?: number;
};

export type QuotaAlertPlatform =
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
  | 'trae'
  | 'workbuddy'
  | 'workbuddy_ai'
  | 'minimaxcode'
  | 'zed';

export function buildExternalImportDedupeKey(payload: {
  providerId: string;
  page: string;
  token: string;
  importUrl?: string | null;
  apiBaseUrl?: string | null;
  minAppVersion?: string | null;
  rawUrl?: string | null;
}): string {
  return [
    payload.providerId,
    payload.page,
    payload.rawUrl ?? '',
    payload.importUrl ?? '',
    payload.apiBaseUrl ?? '',
    payload.minAppVersion ?? '',
    payload.token,
  ].join('|');
}

export function parseVersionParts(value: string | null | undefined): number[] {
  if (!value) return [];
  return value
    .trim()
    .replace(/^v/i, '')
    .split(/[^\d]+/)
    .filter(Boolean)
    .map((part) => Number.parseInt(part, 10))
    .filter((part) => Number.isFinite(part) && part >= 0);
}

export function isVersionLowerThan(currentVersion: string, minimumVersion: string): boolean {
  const currentParts = parseVersionParts(currentVersion);
  const minimumParts = parseVersionParts(minimumVersion);
  if (currentParts.length === 0 || minimumParts.length === 0) return false;
  const maxLength = Math.max(currentParts.length, minimumParts.length);
  for (let index = 0; index < maxLength; index += 1) {
    const current = currentParts[index] ?? 0;
    const minimum = minimumParts[index] ?? 0;
    if (current < minimum) return true;
    if (current > minimum) return false;
  }
  return false;
}

export function normalizeQuotaAlertPlatform(platform: string | undefined): QuotaAlertPlatform {
  switch (platform) {
    case 'codex':
      return 'codex';
    case 'claude':
    case 'claude-cli':
    case 'claude_manager':
    case 'claude_code':
    case 'claude_desktop':
      return 'claude';
    case 'github_copilot':
      return 'github_copilot';
    case 'windsurf':
      return 'windsurf';
    case 'kiro':
      return 'kiro';
    case 'cursor':
      return 'cursor';
    case 'grok':
      return 'grok';
    case 'codebuddy':
      return 'codebuddy';
    case 'codebuddy_cn':
      return 'codebuddy_cn';
    case 'qoder':
      return 'qoder';
    case 'qoder_cn':
      return 'qoder_cn';
    case 'trae':
    case 'trae-solo':
    case 'trae_solo':
    case 'trae-cn':
    case 'trae_cn':
    case 'trae-solo-cn':
    case 'trae_solo_cn':
      return 'trae';
    case 'workbuddy':
      return 'workbuddy';
    case 'workbuddy_ai':
      return 'workbuddy_ai';
    case 'minimaxcode':
      return 'minimaxcode';
    case 'zed':
      return 'zed';
    default:
      return 'antigravity';
  }
}

export function getQuotaAlertPlatformLabel(
  platform: QuotaAlertPlatform,
  t: (key: string, defaultValue: string) => string,
): string {
  switch (platform) {
    case 'codex':
      return t('nav.codex', 'Codex');
    case 'claude':
      return t('nav.claude', 'Claude');
    case 'github_copilot':
      return t('nav.githubCopilot', 'GitHub Copilot');
    case 'windsurf':
      return 'Devin';
    case 'kiro':
      return 'Kiro';
    case 'cursor':
      return 'Cursor';
    case 'grok':
      return 'Grok CLI';
    case 'codebuddy':
      return 'CodeBuddy';
    case 'codebuddy_cn':
      return t('nav.codebuddyCn', 'CodeBuddy CN');
    case 'qoder':
      return t('nav.qoder', 'Qoder');
    case 'qoder_cn':
      return t('nav.qoderCn', 'Qoder CN');
    case 'trae':
      return t('nav.trae', 'Trae');
    case 'workbuddy':
      return t('nav.workbuddy', 'WorkBuddy');
    case 'workbuddy_ai':
      return t('nav.workbuddyAi', 'WorkBuddy AI');
    case 'minimaxcode':
      return t('nav.minimaxcode', 'MiniMax Code');
    case 'zed':
      return t('nav.zed', 'Zed');
    default:
      return t('nav.overview', 'Antigravity IDE');
  }
}

export function getQuotaAlertTargetPage(platform: QuotaAlertPlatform): Page {
  switch (platform) {
    case 'codex':
      return 'codex';
    case 'claude':
      return 'claude';
    case 'github_copilot':
      return 'github-copilot';
    case 'windsurf':
      return 'windsurf';
    case 'kiro':
      return 'kiro';
    case 'cursor':
      return 'cursor';
    case 'grok':
      return 'grok';
    case 'codebuddy':
      return 'codebuddy';
    case 'codebuddy_cn':
      return 'codebuddy-cn';
    case 'qoder':
      return 'qoder';
    case 'qoder_cn':
      return 'qoder-cn';
    case 'trae':
      return 'trae';
    case 'workbuddy_ai':
      return 'workbuddy_ai';
    case 'workbuddy':
      return 'workbuddy';
    case 'minimaxcode':
      return 'minimaxcode';
    case 'zed':
      return 'zed';
    default:
      return 'overview';
  }
}

// Trae 的多个客户端共用账号页，但预警阈值按客户端分别保存。
export function getQuotaAlertQuickSettingsType(platform: string | undefined) {
  switch (platform?.replace(/-/g, '_')) {
    case 'trae_solo': return 'trae_solo';
    case 'trae_cn': return 'trae_cn';
    case 'trae_solo_cn': return 'trae_solo_cn';
  }
  const normalized = normalizeQuotaAlertPlatform(platform);
  // 旧版事件未传平台时指向 Antigravity，未知平台不能写入它的配置。
  if (normalized === 'antigravity' && platform && platform !== 'antigravity') return null;
  return normalized;
}

export function isElementVisible(element: HTMLElement): boolean {
  return element.getClientRects().length > 0;
}

export function triggerPageRefreshButton(): boolean {
  const buttons = Array.from(
    document.querySelectorAll<HTMLButtonElement>('button.btn.btn-secondary.icon-only:not(:disabled)'),
  );
  const target = buttons.find((button) => {
    if (!isElementVisible(button)) return false;
    return !!button.querySelector('svg.lucide-refresh-cw');
  });
  if (!target) return false;
  target.click();
  return true;
}

export function isWindowsPlatform(): boolean {
  const navWithUAData = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = navWithUAData.userAgentData?.platform || navigator.platform || '';
  return platform.toLowerCase().includes('win');
}
