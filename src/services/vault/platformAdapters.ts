import { quotaIssue } from '../../utils/antigravityQuotaIssue';
import i18n from '../../i18n';
import { getPlatformPlanBadge } from '../../presentation/platformPlanBadge';
import type { PlatformId } from '../../types/platform';
import type { Account } from '../../types/account';
import {
  getCodexSkydiveUsage,
  isCodexApiKeyAccount,
  type CodexAccount,
} from '../../types/codex';
import { claudeClientForMode, isClaudeSessionInvalid, type ClaudeAccount } from '../../types/claude';
import type { GeminiDesktopAccount } from '../../types/geminiDesktop';
import {
  antigravityAuthAction,
  buildAntigravityAccountPresentation,
  buildClaudeAccountPresentation,
  buildCodebuddyAccountPresentation,
  buildCodexAccountPresentation,
  buildCursorAccountPresentation,
  buildGitHubCopilotAccountPresentation,
  buildGrokAccountPresentation,
  buildKiroAccountPresentation,
  buildMiniMaxCodeAccountPresentation,
  buildQoderAccountPresentation,
  buildT3codeAccountPresentation,
  buildTraeAccountPresentation,
  buildWindsurfAccountPresentation,
  buildWorkbuddyAccountPresentation,
  buildZcodeAccountPresentation,
  buildZedAccountPresentation,
  formatAntigravityAvailableCredits,
  getAntigravityQuotaDisplayItems,
  type CursorAccountPresentation,
  type KiroAccountPresentation,
  type UnifiedAccountPresentation,
} from '../../presentation/platformAccountPresentation';
import type { ZedAccount } from '../../types/zed';
import type {
  AccountAlertBadge,
  AccountAuthStatus,
  AccountResourceStatus,
  AccountSyncStatus,
  PlatformFeatureVerificationMatrix,
  QuotaDataSource,
  QuotaFreshness,
  QuotaSnapshot,
  QuotaTone,
  RuntimeOs,
  UnifiedVaultAccount,
  VaultDetailField,
  VaultPlatformCapabilities,
  VaultQuotaGroup,
  VaultQuotaMetric,
  VaultQuotaWindow,
} from './vaultTypes';

export function normalizeEpochMs(ts: unknown): number | null {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return null;
  return ts > 1e12 ? Math.round(ts) : Math.round(ts * 1000);
}

function buildQuotaSnapshot(params: {
  authStatus: AccountAuthStatus;
  resourceStatus: AccountResourceStatus;
  syncStatus: AccountSyncStatus;
  remainingPercent: number | null;
  lastSuccessAt: number | null;
  lastAttemptAt: number | null;
  hasCachedData: boolean;
  isStale: boolean;
  errorCode?: string | null;
  errorMessage?: string | null;
}): QuotaSnapshot {
  const {
    authStatus,
    resourceStatus,
    syncStatus,
    remainingPercent,
    lastSuccessAt,
    lastAttemptAt,
    hasCachedData,
    isStale,
    errorCode = null,
    errorMessage = null,
  } = params;

  const hasError = syncStatus === 'error' || Boolean(errorMessage) || authStatus !== 'ok';
  const refreshStatus: QuotaSnapshot['refreshStatus'] =
    syncStatus === 'syncing'
      ? 'refreshing'
      : hasError
        ? 'failed'
        : lastSuccessAt != null
          ? 'succeeded'
          : 'idle';

  let freshness: QuotaFreshness = 'unknown';
  let source: QuotaDataSource = 'none';
  if (hasCachedData) {
    if (isStale || syncStatus === 'stale' || hasError) {
      freshness = 'stale';
      source = 'cache';
    } else if (lastSuccessAt != null) {
      freshness = 'fresh';
      source = 'live';
    } else {
      freshness = 'cached';
      source = 'cache';
    }
  } else if (resourceStatus === 'unlimited' || resourceStatus === 'no_window') {
    freshness = lastSuccessAt != null ? 'fresh' : 'unknown';
    source = lastSuccessAt != null ? 'live' : 'none';
  }

  return {
    authStatus,
    resourceStatus,
    refreshStatus,
    freshness,
    source,
    remainingPercent,
    lastSuccessAt,
    lastAttemptAt,
    requestVersion: 0,
    errorCode,
    errorMessage,
    hasCachedData,
  };
}

function clampPct(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function pctToTone(pct: number): QuotaTone {
  if (pct <= 10) return 'err';
  if (pct <= 35) return 'warn';
  return 'ok';
}

function formatTs(ts: unknown, seconds = false): string | undefined {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return undefined;
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return undefined;
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${d.getFullYear()}/${mm}/${dd} ${hh}:${mi}${seconds ? ':' + ss : ''}`;
}

function formatRelativeReset(ts: number | null | undefined, nowMs: number): string | undefined {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return undefined;
  const ms = ts > 1e12 ? ts : ts * 1000;
  const diffSec = Math.floor((ms - nowMs) / 1000);
  if (diffSec <= 0) return '已重置';
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  if (days > 0) return `${days}天 ${hours}小时后重置`;
  if (hours > 0) return `${hours}小时 ${mins}分钟后重置`;
  return `${Math.max(1, mins)}分钟后重置`;
}

function parseSubscriptionExpiry(raw: string | undefined, nowMs: number): {
  text?: string;
  daysLeft: number | null;
  expired: boolean;
} {
  if (!raw || !raw.trim()) return { daysLeft: null, expired: false };
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) return { text: raw.trim(), daysLeft: null, expired: false };
  const d = new Date(parsed);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  const dateStr = `${mm}/${dd} ${hh}:${mi}`;
  const diffMs = parsed - nowMs;
  if (diffMs <= 0) {
    return { text: `已过期（${dateStr}）`, daysLeft: 0, expired: true };
  }
  const days = Math.ceil(diffMs / 86_400_000);
  return { text: `订阅剩余 ${days} 天 · ${dateStr} 到期`, daysLeft: days, expired: false };
}

function asStringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
}

function defaultCapabilities(platformId: PlatformId, label: string): VaultPlatformCapabilities {
  return {
    platformId,
    label,
    supportsSwitch: true,
    supportsSingleRefresh: true,
    supportsAllRefresh: true,
    supportsOAuth: false,
    supportsLocalImport: true,
    supportsJsonImport: true,
    supportsApiKeyImport: false,
    supportsExport: true,
    supportsTags: true,
    supportsNotes: false,
    supportsCliLaunch: false,
    supportsSubscriptionRefresh: false,
    supportsExtensionSync: false,
    supportsAgyToolsImport: false,
    supportsActiveAccountDetection: false,
    supportsDeviceFingerprint: false,
    supportsPreSendHook: false,
    supportsSessionManagement: true,
    supportsSocks5Proxy: true,
    deviceFingerprintTargetId: null,
    featureVerification: {
      accountSwitch: 'implemented_unverified',
      quotaQuery: 'implemented_unverified',
      sessionManagement: 'implemented_unverified',
      deviceFingerprint: 'unsupported',
      preSendCheck: 'unsupported',
    },
  };
}

/** Authoritative per-platform capability matrix used by both UI and acceptance tests. */
export const PLATFORM_CAPABILITY_MATRIX: Record<PlatformId, VaultPlatformCapabilities> = {
  codex: {
    ...defaultCapabilities('codex', 'Codex'),
    supportsOAuth: true,
    supportsApiKeyImport: true,
    supportsNotes: true,
    supportsCliLaunch: true,
    supportsSubscriptionRefresh: true,
    supportsActiveAccountDetection: true,
    supportsDeviceFingerprint: true,
    supportsPreSendHook: true,
    supportsSocks5Proxy: true,
    deviceFingerprintTargetId: 'codex',
    osNotes: {
      windows: '设备编号仅修改 ~/.codex/installation_id，不修改 Windows MachineGuid。',
      macos: 'Keychain 与 auth.json 双源只读探测；运行中进程仍需重启确认。',
      linux: '仅验证了自动化逻辑；Linux 桌面真机尚未实测。',
    },
    osFeatureVerification: {
      windows: {
        accountSwitch: 'automated_tested',
        quotaQuery: 'automated_tested',
        sessionManagement: 'automated_tested',
        deviceFingerprint: 'automated_tested',
        preSendCheck: 'automated_tested',
      },
      macos: {
        accountSwitch: 'implemented_unverified',
        quotaQuery: 'automated_tested',
        sessionManagement: 'implemented_unverified',
        deviceFingerprint: 'implemented_unverified',
        preSendCheck: 'implemented_unverified',
      },
      linux: {
        accountSwitch: 'implemented_unverified',
        quotaQuery: 'implemented_unverified',
        sessionManagement: 'implemented_unverified',
        deviceFingerprint: 'unsupported',
        preSendCheck: 'unsupported',
      },
    },
    osCapabilityOverrides: {
      linux: { supportsDeviceFingerprint: false, supportsPreSendHook: false, deviceFingerprintTargetId: null },
    },
    featureVerification: {
      accountSwitch: 'automated_tested',
      quotaQuery: 'automated_tested',
      sessionManagement: 'automated_tested',
      deviceFingerprint: 'automated_tested',
      preSendCheck: 'automated_tested',
    },
  },
  antigravity: {
    ...defaultCapabilities('antigravity', 'Antigravity'),
    supportsOAuth: true,
    supportsApiKeyImport: true,
    supportsNotes: true,
    supportsCliLaunch: true,
    supportsExtensionSync: true,
    supportsAgyToolsImport: true,
    supportsActiveAccountDetection: true,
    supportsDeviceFingerprint: true,
    supportsPreSendHook: false,
    supportsSocks5Proxy: true,
    deviceFingerprintTargetId: 'antigravity',
    osNotes: {
      windows: '独立探测经典版凭据与 state.vscdb，不与 Antigravity IDE 混淆。',
    },
    featureVerification: {
      accountSwitch: 'automated_tested',
      quotaQuery: 'automated_tested',
      sessionManagement: 'implemented_unverified',
      deviceFingerprint: 'automated_tested',
      preSendCheck: 'unsupported',
    },
  },
  antigravity_ide: {
    ...defaultCapabilities('antigravity_ide', 'Antigravity IDE'),
    supportsOAuth: true,
    supportsApiKeyImport: true,
    supportsNotes: true,
    supportsCliLaunch: true,
    supportsExtensionSync: true,
    supportsAgyToolsImport: true,
    supportsActiveAccountDetection: true,
    supportsDeviceFingerprint: false,
    supportsPreSendHook: false,
    supportsSocks5Proxy: true,
    deviceFingerprintTargetId: null,
    osNotes: {
      windows: '独立目录识别已接入；设备编号暂未单独适配，列入后续计划。',
    },
    featureVerification: {
      accountSwitch: 'implemented_unverified',
      quotaQuery: 'automated_tested',
      sessionManagement: 'implemented_unverified',
      deviceFingerprint: 'unsupported',
      preSendCheck: 'unsupported',
    },
    unsupportedNotes: 'Antigravity IDE 暂不支持设备编号写入，禁止回落写入经典版目录。',
  },
  claude_manager: {
    ...defaultCapabilities('claude_manager', 'Claude'),
    supportsOAuth: true,
    supportsApiKeyImport: true,
    supportsNotes: true,
    supportsCliLaunch: true,
    supportsActiveAccountDetection: true,
    supportsDeviceFingerprint: false,
    supportsPreSendHook: true,
    supportsSocks5Proxy: false,
    deviceFingerprintTargetId: null,
    osNotes: {
      windows: 'Claude Code 支持本地登录识别；Claude Desktop 会话受系统加密保护暂无法明文核对。不支持 SOCKS5 代理。',
    },
    featureVerification: {
      accountSwitch: 'automated_tested',
      quotaQuery: 'automated_tested',
      sessionManagement: 'implemented_unverified',
      deviceFingerprint: 'unsupported',
      preSendCheck: 'automated_tested',
    },
    unsupportedNotes: 'Claude 不支持 SOCKS5 代理，请使用 HTTP/HTTPS 代理。',
  },
  cursor: {
    ...defaultCapabilities('cursor', 'Cursor'),
    supportsOAuth: true,
    supportsDeviceFingerprint: true,
    deviceFingerprintTargetId: 'cursor',
  },
  'github-copilot': {
    ...defaultCapabilities('github-copilot', 'GitHub Copilot'),
    supportsOAuth: true,
  },
  windsurf: {
    ...defaultCapabilities('windsurf', 'Windsurf'),
    supportsOAuth: false,
    supportsDeviceFingerprint: true,
    deviceFingerprintTargetId: 'windsurf',
    unsupportedNotes: 'Windsurf 暂不支持内建 OAuth 跳转，请使用本机导入或 JSON 导入。',
  },
  kiro: {
    ...defaultCapabilities('kiro', 'Kiro'),
    supportsOAuth: true,
    supportsDeviceFingerprint: true,
    deviceFingerprintTargetId: 'kiro',
  },
  gemini_desktop: {
    ...defaultCapabilities('gemini_desktop', 'Gemini Desktop'),
    supportsOAuth: true,
    supportsLocalImport: false,
    supportsJsonImport: false,
    supportsExport: false,
    supportsNotes: true,
    osCapabilityOverrides: {
      windows: { supportsSwitch: false, supportsOAuth: false },
      linux: { supportsSwitch: false, supportsOAuth: false },
      macos: { supportsSwitch: true, supportsOAuth: true },
    },
    osFeatureVerification: {
      windows: {
        accountSwitch: 'unsupported',
        quotaQuery: 'implemented_unverified',
      },
      macos: {
        accountSwitch: 'implemented_unverified',
        quotaQuery: 'implemented_unverified',
      },
    },
    unsupportedNotes: 'Gemini Desktop 桌面端切换与 OAuth 后端当前仅在 macOS 编译启用；Windows 可查看已同步的本地状态。',
  },
  grok: {
    ...defaultCapabilities('grok', 'Grok'),
    supportsOAuth: true,
    supportsExport: false,
    unsupportedNotes: 'Grok 会话绑定本机设备状态，已从通用凭据导出中排除。',
  },
  zed: defaultCapabilities('zed', 'Zed'),
  trae: {
    ...defaultCapabilities('trae', 'Trae'),
    supportsDeviceFingerprint: true,
    deviceFingerprintTargetId: 'trae',
  },
  trae_solo: defaultCapabilities('trae_solo', 'Trae SOLO'),
  trae_cn: defaultCapabilities('trae_cn', 'Trae CN'),
  trae_solo_cn: defaultCapabilities('trae_solo_cn', 'Trae SOLO CN'),
  codebuddy: {
    ...defaultCapabilities('codebuddy', 'CodeBuddy'),
    supportsOAuth: true,
  },
  codebuddy_cn: {
    ...defaultCapabilities('codebuddy_cn', 'CodeBuddy CN'),
    supportsOAuth: true,
  },
  qoder: defaultCapabilities('qoder', 'Qoder'),
  qoder_cn: defaultCapabilities('qoder_cn', 'Qoder CN'),
  workbuddy: {
    ...defaultCapabilities('workbuddy', 'WorkBuddy'),
    supportsOAuth: true,
  },
  workbuddy_ai: {
    ...defaultCapabilities('workbuddy_ai', 'WorkBuddy AI'),
    supportsOAuth: true,
    supportsLocalImport: false,
    unsupportedNotes: 'WorkBuddy AI 通过 OAuth 或 JSON 导入管理。',
  },
  minimaxcode: {
    ...defaultCapabilities('minimaxcode', 'MiniMax Code'),
    supportsOAuth: true,
  },
  zcode: {
    ...defaultCapabilities('zcode', 'ZCode'),
    supportsOAuth: true,
  },
  t3code: defaultCapabilities('t3code', 'T3Code'),
  orca: {
    ...defaultCapabilities('orca', 'Orca'),
    supportsExport: false,
    unsupportedNotes: 'Orca 账号通过本机导入管理，暂未接入通用凭据导出。',
  },
  codex_api_service: {
    ...defaultCapabilities('codex_api_service', 'Codex API Service'),
    supportsLocalImport: false,
    supportsOAuth: false,
    supportsApiKeyImport: true,
    unsupportedNotes: 'Codex API Service 请在自定义供应商或 API Key 入口配置。',
  },
};

export function detectRuntimeOs(): RuntimeOs {
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent.toLowerCase();
    if (ua.includes('win')) return 'windows';
    if (ua.includes('mac')) return 'macos';
    if (ua.includes('linux')) return 'linux';
  }
  const proc = (globalThis as { process?: { platform?: string } }).process;
  if (proc?.platform === 'win32') return 'windows';
  if (proc?.platform === 'darwin') return 'macos';
  if (proc?.platform === 'linux') return 'linux';
  return 'unknown';
}

export function getPlatformCapabilities(platformId: PlatformId): VaultPlatformCapabilities {
  return PLATFORM_CAPABILITY_MATRIX[platformId] ?? defaultCapabilities(platformId, platformId);
}

export function getPlatformCapabilitiesForOs(
  platformId: PlatformId,
  os: RuntimeOs = detectRuntimeOs(),
): VaultPlatformCapabilities & { os: RuntimeOs; osNote: string | null } {
  const base = getPlatformCapabilities(platformId);
  const capOverrides = base.osCapabilityOverrides?.[os];
  const verOverrides = base.osFeatureVerification?.[os];
  const mergedVerification =
    base.featureVerification && verOverrides
      ? { ...base.featureVerification, ...verOverrides }
      : base.featureVerification;
  return {
    ...base,
    ...(capOverrides ?? {}),
    featureVerification: mergedVerification,
    os,
    osNote: base.osNotes?.[os] ?? null,
  };
}

export type { PlatformFeatureVerificationMatrix };

/**
 * Deduplication key using platformId + stable account/org ID FIRST.
 * Email alone is NEVER sufficient because the same email can belong to
 * multiple platforms, organizations, or workspaces.
 */
export function buildAccountDedupKey(input: {
  platformId: PlatformId | string;
  stableId?: string | null;
  orgId?: string | null;
  email?: string | null;
}): string {
  const pid = String(input.platformId).trim().toLowerCase();
  const org = (input.orgId ?? '').trim().toLowerCase();
  const stable = (input.stableId ?? '').trim().toLowerCase();
  const email = (input.email ?? '').trim().toLowerCase();
  if (stable) return `${pid}::id:${stable}${org ? `::org:${org}` : ''}`;
  if (email) return `${pid}::email:${email}${org ? `::org:${org}` : ''}`;
  return `${pid}::unknown`;
}

export function classifyAccountDuplicate(
  candidate: { platformId: string; stableId?: string | null; orgId?: string | null; email?: string | null },
  existing: Array<{ platformId: string; stableId?: string | null; orgId?: string | null; email?: string | null }>,
): 'new' | 'duplicate' {
  const cKey = buildAccountDedupKey(candidate);
  const cOrg = (candidate.orgId ?? '').trim().toLowerCase();
  const cEmail = (candidate.email ?? '').trim().toLowerCase();
  for (const ex of existing) {
    if (ex.platformId.toLowerCase() !== candidate.platformId.toLowerCase()) continue;
    if (buildAccountDedupKey(ex) === cKey) return 'duplicate';
    const exOrg = (ex.orgId ?? '').trim().toLowerCase();
    const exEmail = (ex.email ?? '').trim().toLowerCase();
    if (cEmail && exEmail && cEmail === exEmail && cOrg === exOrg) {
      return 'duplicate';
    }
  }
  return 'new';
}

/** Safe JSON exporter: strips ALL tokens, passwords, API keys, and sensitive notes by default. */
export function buildSafeAccountExportJson(accounts: UnifiedVaultAccount[]): string {
  const payload = {
    schema: 'songsong.vault.safe-export',
    version: 1,
    includesCredentials: false,
    exportedAt: new Date().toISOString(),
    accounts: accounts.map((a) => ({
      id: a.id,
      platformId: a.platformId,
      label: a.label,
      subLabel: a.subLabel,
      planBadge: a.planBadge,
      authStatus: a.authStatus,
      resourceStatus: a.resourceStatus,
      syncStatus: a.syncStatus,
      alerts: a.alerts.map((x) => x.label),
      quotaMetrics: a.quotaMetrics.map((m) => ({
        key: m.key,
        label: m.label,
        valueText: m.valueText,
        percentage: m.percentage,
        subText: m.subText,
      })),
      quotaGroups: a.quotaGroups,
      subscriptionExpiryText: a.extras.subscriptionExpiryText,
      resetCreditsAvailable: a.extras.resetCreditsAvailable,
      availableCreditsText: a.extras.availableCreditsText,
      teamName: a.extras.teamName,
      orgId: a.extras.orgId,
      tags: a.extras.tags,
      note: a.extras.hasSensitiveNote ? undefined : a.extras.note || undefined,
      provenance: a.provenance,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

function mapPresentationMetrics(
  pres: UnifiedAccountPresentation | null,
  primaryCount: number,
): VaultQuotaMetric[] {
  if (!pres?.quotaItems?.length) return [];
  // ZERO .slice() truncation: every single metric is preserved!
  return pres.quotaItems.map((m, idx) => {
    const pct = clampPct(m.progressPercent ?? m.percentage);
    const tone: QuotaTone =
      m.showProgress === false
        ? 'neutral'
        : m.quotaClass === 'critical' || m.quotaClass === 'low'
          ? 'err'
          : m.quotaClass === 'medium'
            ? 'warn'
            : pctToTone(pct);
    return {
      key: m.key,
      label: m.localizedLabel || m.label,
      valueText: m.valueText || `${pct}%`,
      percentage: pct,
      tone,
      subText: m.resetText || m.hintText || m.amountText || undefined,
      hintText: m.hintText || undefined,
      showProgress: m.showProgress !== false,
      tier: idx < primaryCount ? 'primary' : 'secondary',
      used: m.used,
      total: m.total,
      left: m.left,
      resetAt: m.resetAt,
    };
  });
}

function deriveResourceStatus(
  metrics: VaultQuotaMetric[],
  alerts: AccountAlertBadge[],
  hints?: { unlimited?: boolean; unsupported?: boolean; noWindow?: boolean },
): AccountResourceStatus {
  if (hints?.unsupported) return 'unsupported';
  if (alerts.some((a) => a.key === 'overdue')) return 'overdue';
  if (alerts.some((a) => a.key === 'subscription_expired')) return 'expired';
  if (alerts.some((a) => a.key === 'quota_exhausted' || a.key === 'weekly_blocked')) return 'exhausted';
  if (hints?.unlimited) return 'unlimited';
  const progressMetrics = metrics.filter((m) => m.showProgress !== false);
  if (progressMetrics.length === 0) return hints?.noWindow ? 'no_window' : 'unknown';
  if (progressMetrics.some((m) => m.percentage <= 0)) return 'exhausted';
  if (progressMetrics.some((m) => m.percentage <= 20)) return 'low';
  return 'healthy';
}

function buildGenericPresentation(platformId: PlatformId, raw: unknown): UnifiedAccountPresentation | null {
  const t = i18n.t.bind(i18n);
  try {
    switch (platformId) {
      case 'codex': return buildCodexAccountPresentation(raw as CodexAccount, t);
      case 'antigravity':
      case 'antigravity_ide': return buildAntigravityAccountPresentation(raw as Account, [], t);
      case 'claude_manager': return buildClaudeAccountPresentation(raw as ClaudeAccount, t);
      case 'github-copilot': return buildGitHubCopilotAccountPresentation(raw as never, t);
      case 'cursor': return buildCursorAccountPresentation(raw as never, t);
      case 'windsurf': return buildWindsurfAccountPresentation(raw as never, t);
      case 'kiro': return buildKiroAccountPresentation(raw as never, t);
      case 'grok': return buildGrokAccountPresentation(raw as never, t);
      case 'trae':
      case 'trae_solo':
      case 'trae_cn':
      case 'trae_solo_cn': return buildTraeAccountPresentation(raw as never, t);
      case 'codebuddy':
      case 'codebuddy_cn': return buildCodebuddyAccountPresentation(raw as never, t);
      case 'qoder':
      case 'qoder_cn': return buildQoderAccountPresentation(raw as never, t);
      case 'workbuddy': return buildWorkbuddyAccountPresentation(raw as never, t, false, false);
      case 'workbuddy_ai': return buildWorkbuddyAccountPresentation(raw as never, t, false, true);
      case 'minimaxcode': return buildMiniMaxCodeAccountPresentation(raw as never, t);
      case 'zed': return buildZedAccountPresentation(raw as ZedAccount, t);
      case 'zcode': return buildZcodeAccountPresentation(raw as never, t);
      case 't3code': return buildT3codeAccountPresentation(raw as never, t);
      default: return null;
    }
  } catch {
    return null;
  }
}

export function adaptCodexAccount(
  raw: CodexAccount,
  activeId: string | null,
  nowMs: number = Date.now(),
): UnifiedVaultAccount {
  const t = i18n.t.bind(i18n);
  const pres = buildCodexAccountPresentation(raw, t, nowMs);
  const quotaMetrics = mapPresentationMetrics(pres, 3);
  const alerts: AccountAlertBadge[] = [];
  let authStatus: AccountAuthStatus = 'ok';
  let syncStatus: AccountSyncStatus = 'ok';

  // Preserve Skydive trial quota (never silently dropped!)
  const skydive = getCodexSkydiveUsage(raw);
  if (skydive) {
    const pct = clampPct(skydive.percent);
    quotaMetrics.push({
      key: 'skydive',
      label: 'Skydive',
      tag: skydive.trial ? '试用' : undefined,
      valueText: `${pct}%`,
      percentage: pct,
      tone: pctToTone(pct),
      subText: skydive.resetAt ? formatRelativeReset(skydive.resetAt, nowMs) : '试用额度',
      showProgress: true,
      tier: quotaMetrics.length < 4 ? 'primary' : 'secondary',
      resetAt: skydive.resetAt,
    });
  }

  // Subscription expiry
  const sub = parseSubscriptionExpiry(raw.subscription_active_until, nowMs);
  if (sub.expired) {
    alerts.push({
      key: 'subscription_expired',
      label: '订阅已过期',
      severity: 'danger',
      detail: sub.text,
      persistent: true,
    });
  }

  // Reset credits
  const resetCredits =
    typeof raw.quota?.reset_credits_available === 'number'
      ? raw.quota.reset_credits_available
      : Array.isArray(raw.quota?.reset_credits)
        ? raw.quota.reset_credits.length
        : null;
  const resetExpiry = formatTs(raw.quota?.reset_credits_next_expires_at);

  // Auth / error alerts
  if (raw.requires_reauth) {
    authStatus = 'reauth_required';
    alerts.push({
      key: 'reauth_required',
      label: '需重新登录',
      severity: 'danger',
      detail: raw.reauth_reason || '授权已失效，请重新登录',
      persistent: true,
    });
  }
  if (raw.quota_error?.message) {
    syncStatus = 'error';
    alerts.push({
      key: 'quota_error',
      label: '额度同步异常',
      severity: 'warning',
      detail: raw.quota_error.message,
      persistent: true,
    });
  } else if (quotaMetrics.length === 0) {
    syncStatus = isCodexApiKeyAccount(raw) ? 'ok' : 'never';
  }
  if (quotaMetrics.some((m) => m.key === 'secondary' && m.percentage <= 0)) {
    alerts.push({
      key: 'quota_exhausted',
      label: '周额度耗尽',
      severity: 'danger',
      persistent: true,
    });
  }

  const teamName = raw.account_name?.trim() || undefined;
  const detailFields: VaultDetailField[] = [];
  if (raw.user_id) detailFields.push({ key: 'user_id', label: 'User ID', value: raw.user_id, mono: true });
  if (raw.account_id) detailFields.push({ key: 'account_id', label: 'Account ID', value: raw.account_id, mono: true });
  if (raw.organization_id) detailFields.push({ key: 'org_id', label: '组织 ID', value: raw.organization_id, mono: true });
  if (raw.account_structure) detailFields.push({ key: 'structure', label: '账户类型', value: raw.account_structure });
  if (sub.text) detailFields.push({ key: 'subscription', label: '订阅状态', value: sub.text });
  if (resetCredits != null) {
    detailFields.push({
      key: 'reset_credits',
      label: '主动重置次数',
      value: `${resetCredits} 次${resetExpiry ? `（最近到期 ${resetExpiry}）` : ''}`,
    });
  }
  if (raw.api_base_url?.trim()) {
    detailFields.push({ key: 'api_base_url', label: '接口地址', value: raw.api_base_url.trim(), mono: true });
  }
  if (raw.token_source_mode) detailFields.push({ key: 'auth_source', label: '认证来源', value: raw.token_source_mode });

  const caps = getPlatformCapabilities('codex');
  const codexAddedSource = raw.api_provider_id?.startsWith('cc_switch_')
    ? 'CC Switch · API Key'
    : raw.token_source_mode || (isCodexApiKeyAccount(raw) ? 'API Key' : 'OAuth / 本机');
  const isCodexApiKey = isCodexApiKeyAccount(raw);
  const codexUnlimited = Boolean(
    raw.quota?.raw_data &&
      typeof raw.quota.raw_data === 'object' &&
      (raw.quota.raw_data as Record<string, unknown>).unlimited === true,
  );
  const codexNoWindow = Boolean(
    raw.quota &&
      raw.quota.hourly_window_present === false &&
      raw.quota.weekly_window_present === false &&
      quotaMetrics.filter((m) => m.showProgress !== false).length === 0,
  );
  const resourceStatus = deriveResourceStatus(quotaMetrics, alerts, {
    unlimited: codexUnlimited,
    unsupported: isCodexApiKey && quotaMetrics.length === 0,
    noWindow: codexNoWindow,
  });
  const lastSuccessAt = normalizeEpochMs(raw.usage_updated_at);
  const lastAttemptAt = normalizeEpochMs(raw.usage_last_attempt_at) ?? lastSuccessAt;
  const quotaPct = quotaMetrics[0]?.percentage ?? null;
  const quotaSnapshot = buildQuotaSnapshot({
    authStatus,
    resourceStatus,
    syncStatus,
    remainingPercent: quotaPct,
    lastSuccessAt,
    lastAttemptAt,
    hasCachedData: quotaMetrics.length > 0,
    isStale: Boolean(raw.quota_error?.message),
    errorCode: raw.quota_error?.code ?? (raw.requires_reauth ? 'AUTH_REQUIRED' : null),
    errorMessage: raw.quota_error?.message || raw.reauth_reason || null,
  });
  return {
    id: raw.id,
    platformId: 'codex',
    label: pres.displayName || raw.email || raw.id,
    subLabel: raw.email && raw.email !== pres.displayName ? raw.email : teamName,
    planBadge: pres.planLabel || raw.plan_type || undefined,
    planClass: pres.planClass,
    planTitle: pres.planTitle,
    active: activeId === raw.id,
    authStatus,
    resourceStatus,
    syncStatus,
    quotaSnapshot,
    alerts,
    quotaPct,
    quotaMetrics,
    footerMeta: sub.text || pres.cycleText || raw.api_base_url?.trim() || undefined,
    switchedAtText: formatTs(raw.last_switched_at ?? raw.last_used),
    provenance: {
      addedSource: codexAddedSource,
      createdAtText: formatTs(raw.created_at),
      lastSyncedAtText: formatTs(raw.subscription_query_last_success_at ?? raw.token_updated_at),
      // 只显示成功读取额度的时间，切号、续登录和失败都不更新它。
      lastRefreshedAtText: formatTs(raw.usage_updated_at, true),
      lastSwitchedAtText: formatTs(raw.last_switched_at ?? raw.last_used),
      lastError: raw.quota_error?.message || raw.reauth_reason || raw.subscription_query_last_error,
    },
    extras: {
      teamName,
      orgId: raw.organization_id,
      stableAccountId: raw.account_id || raw.user_id || raw.id,
      subscriptionExpiryText: sub.text,
      subscriptionRemainingDays: sub.daysLeft,
      subscriptionExpired: sub.expired,
      resetCreditsAvailable: resetCredits,
      resetCreditsExpiryText: resetExpiry,
      userIdText: raw.user_id,
      tags: asStringArray(raw.tags),
      note: raw.account_note || '',
      hasSensitiveNote: Boolean(raw.account_password || raw.two_factor_secret),
      authAction: raw.requires_reauth ? 'login' : null,
      detailFields,
    },
    capabilities: caps,
    source: 'live',
  };
}

export function adaptAntigravityAccount(
  raw: Account,
  platformId: 'antigravity' | 'antigravity_ide',
  activeId: string | null,
  nowMs: number = Date.now(),
): UnifiedVaultAccount {
  const t = i18n.t.bind(i18n);
  const pres = buildAntigravityAccountPresentation(raw, [], t, nowMs);
  const displayItems = getAntigravityQuotaDisplayItems(raw, [], { nowMs });
  const creditsText = formatAntigravityAvailableCredits(raw);
  const alerts: AccountAlertBadge[] = [];
  let authStatus: AccountAuthStatus = 'ok';
  let syncStatus: AccountSyncStatus = 'ok';

  // Group ALL Antigravity windows (Gemini / Claude / Carbon / extra groups) — ZERO slice!
  const groupMap = new Map<string, VaultQuotaGroup>();
  const ensureGroup = (family: VaultQuotaGroup['family'], label: string): VaultQuotaGroup => {
    const key = `${family}:${label}`;
    let g = groupMap.get(key);
    if (!g) {
      g = { family, label, windows: [] };
      groupMap.set(key, g);
    }
    return g;
  };
  for (const item of displayItems) {
    const lower = item.key.toLowerCase();
    const family: VaultQuotaGroup['family'] = lower.startsWith('carbon:')
      ? 'carbon'
      : lower.startsWith('gemini:')
        ? 'gemini'
        : lower.startsWith('claude:')
          ? 'claude'
          : 'other';
    const gLabel = item.summaryGroup?.name || (family === 'gemini' ? 'Gemini' : family === 'claude' ? 'Claude' : family === 'carbon' ? 'Carbon' : item.label.split(' (')[0]);
    const periodMatch = /\(([^)]+)\)$/.exec(item.label);
    const win: VaultQuotaWindow = {
      id: item.key,
      period: periodMatch ? periodMatch[1] : item.label,
      percentage: clampPct(item.percentage),
      resetText: item.resetTime ? formatTs(Date.parse(item.resetTime)) : undefined,
      tone: item.blockedByWeekly ? 'err' : pctToTone(clampPct(item.percentage)),
      stale: item.stale,
      blockedByWeekly: item.blockedByWeekly,
    };
    ensureGroup(family, gLabel).windows.push(win);
  }
  const quotaGroups = Array.from(groupMap.values());

  const quotaMetrics: VaultQuotaMetric[] = displayItems.map((item, idx) => ({
    key: item.key,
    label: item.label,
    valueText: item.blockedByWeekly ? '已受周限额阻断' : `${clampPct(item.percentage)}%`,
    percentage: item.blockedByWeekly ? 0 : clampPct(item.percentage),
    tone: item.blockedByWeekly ? 'err' : pctToTone(clampPct(item.percentage)),
    subText: item.stale
      ? '缓存数据（刷新失败）'
      : item.resetTime
        ? `重置：${formatTs(Date.parse(item.resetTime)) || item.resetTime}`
        : undefined,
    showProgress: !item.blockedByWeekly,
    tier: idx < 4 ? 'primary' : 'secondary',
    resetAt: item.resetTime,
  }));

  if (displayItems.some((d) => d.blockedByWeekly)) {
    alerts.push({
      key: 'weekly_blocked',
      label: '周额度耗尽',
      severity: 'danger',
      detail: '周额度已耗尽，5 小时窗口暂不可用',
      persistent: true,
    });
  }
  if (raw.quota?.quota_data_stale || raw.quota?.quota_summary_stale) {
    syncStatus = 'stale';
    alerts.push({
      key: 'stale',
      label: '配额已过期',
      severity: 'warning',
      detail: '最近一次刷新失败，当前显示缓存数据',
      persistent: true,
    });
  }
  if (raw.quota?.is_forbidden) {
    authStatus = 'banned';
    alerts.push({
      key: 'forbidden',
      label: '账号受限',
      severity: 'danger',
      detail: '上游接口返回 forbidden 状态',
      persistent: true,
    });
  }
  const action = antigravityAuthAction(raw);
  if (raw.pending_oauth) {
    authStatus = 'pending_oauth';
    alerts.push({
      key: 'pending_oauth',
      label: '待授权登录',
      severity: 'warning',
      persistent: true,
    });
  } else if (raw.disabled_reason === 'tos_violation') {
    authStatus = 'banned';
    alerts.push({
      key: 'tos_violation',
      label: '已封禁 (ToS)',
      severity: 'danger',
      persistent: true,
    });
  } else if (action === 'verify') {
    authStatus = 'verification_required';
    alerts.push({
      key: 'verify_required',
      label: '需要身份验证',
      severity: 'danger',
      detail: raw.quota_error?.message || raw.agy_quota_check?.error?.detail,
      persistent: true,
    });
  } else if (action === 'login') {
    authStatus = 'reauth_required';
    alerts.push({
      key: 'reauth_required',
      label: '需重新登录',
      severity: 'danger',
      detail: raw.quota_error?.message || raw.disabled_reason,
      persistent: true,
    });
  } else if (raw.disabled) {
    authStatus = 'disabled';
    alerts.push({
      key: 'disabled',
      label: '已停用',
      severity: 'danger',
      detail: raw.disabled_reason,
      persistent: true,
    });
  }
  const issue = quotaIssue(raw);
  const agyErrorDetail = raw.agy_quota_check?.error?.detail?.trim();
  const agyErrorReason = raw.agy_quota_check?.error?.reason?.trim();
  if (issue) {
    syncStatus = 'error';
    if (!alerts.some((a) => a.key === 'reauth_required' || a.key === 'verify_required')) {
      const issueLabel = i18n.t(issue.key);
      const alertDetail = agyErrorDetail ? `${issueLabel}：${agyErrorDetail}` : issueLabel;
      alerts.push({
        key: 'quota_error',
        label: '额度未更新',
        severity: 'warning',
        detail: alertDetail,
        persistent: true,
      });
    }
  }

  const detailFields: VaultDetailField[] = [];
  if (raw.token?.project_id || raw.quota?.project_id) {
    detailFields.push({ key: 'project_id', label: 'Project ID', value: String(raw.quota?.project_id || raw.token?.project_id), mono: true });
  }
  if (creditsText) detailFields.push({ key: 'ai_credits', label: '可用 AI 积分', value: creditsText });
  if (raw.quota?.subscription_tier) detailFields.push({ key: 'tier', label: '订阅层级', value: raw.quota.subscription_tier });
  if (raw.token?.oauth_client_key) detailFields.push({ key: 'oauth_client', label: 'OAuth 客户端', value: raw.token.oauth_client_key });
  if (agyErrorDetail || agyErrorReason) {
    detailFields.push({
      key: 'quota_diagnostic',
      label: '最近查询诊断',
      value: [agyErrorReason, agyErrorDetail].filter(Boolean).join(' · '),
      mono: true,
    });
  }

  const accountEmail = raw.email?.trim() || raw.token?.email?.trim() || '';
  const displayName = raw.name?.trim() || '';
  const agyResourceStatus = deriveResourceStatus(quotaMetrics, alerts, {
    unsupported: raw.quota?.quota_unsupported === true,
    noWindow: Boolean(raw.quota && !raw.quota.quota_unsupported && quotaMetrics.length === 0),
  });
  const agyLastSuccessAt = normalizeEpochMs(
    raw.usage_updated_at ?? raw.quota?.quota_summary_updated_at ?? (raw.quota?.quota_data_stale ? null : raw.quota?.last_updated),
  );
  const agyLastAttemptAt =
    normalizeEpochMs(raw.usage_last_attempt_at ?? raw.agy_quota_check?.started_at ?? raw.quota?.last_updated) ??
    agyLastSuccessAt;
  const agyIsStale = Boolean(raw.quota?.quota_data_stale || raw.quota?.quota_summary_stale || issue);
  const agyQuotaPct = quotaMetrics[0]?.percentage ?? null;
  const quotaSnapshot = buildQuotaSnapshot({
    authStatus,
    resourceStatus: agyResourceStatus,
    syncStatus,
    remainingPercent: agyQuotaPct,
    lastSuccessAt: agyLastSuccessAt,
    lastAttemptAt: agyLastAttemptAt,
    hasCachedData: quotaMetrics.length > 0,
    isStale: agyIsStale,
    errorCode: agyErrorReason ?? (issue ? issue.key : null),
    errorMessage: agyErrorDetail ?? (issue ? i18n.t(issue.key) : raw.disabled_reason ?? null),
  });

  return {
    id: raw.id,
    platformId,
    label: accountEmail || displayName || raw.id,
    subLabel: accountEmail && displayName && displayName !== accountEmail ? displayName : undefined,
    planBadge: pres.planLabel || raw.quota?.subscription_tier || undefined,
    planClass: pres.planClass,
    planTitle: pres.planTitle,
    active: activeId === raw.id,
    authStatus,
    resourceStatus: agyResourceStatus,
    syncStatus,
    quotaSnapshot,
    alerts,
    quotaPct: agyQuotaPct,
    quotaMetrics,
    quotaGroups: quotaGroups.length > 0 ? quotaGroups : undefined,
    footerMeta: creditsText ? `可用 AI 积分: ${creditsText}` : undefined,
    switchedAtText: formatTs(raw.last_switched_at ?? raw.last_used),
    provenance: {
      addedSource: raw.token?.oauth_client_key || 'OAuth / 本机',
      createdAtText: formatTs(raw.created_at),
      lastSyncedAtText: formatTs(raw.quota?.last_updated),
      lastRefreshedAtText: formatTs(agyLastSuccessAt, true),
      lastSwitchedAtText: formatTs(raw.last_switched_at ?? raw.last_used),
      lastError: issue ? i18n.t(issue.key) : raw.disabled_reason,
    },
    extras: {
      orgId: raw.quota?.project_id || raw.token?.project_id,
      stableAccountId: raw.token?.email || raw.id,
      availableCreditsText: creditsText || undefined,
      tags: asStringArray(raw.tags),
      note: raw.notes || '',
      hasSensitiveNote: Boolean(raw.account_password || raw.two_factor_secret),
      authAction: action,
      detailFields,
    },
    capabilities: getPlatformCapabilities(platformId),
    source: 'live',
  };
}

export function adaptGeminiDesktopAccount(
  raw: GeminiDesktopAccount,
  activeId: string | null,
  nowMs: number = Date.now(),
): UnifiedVaultAccount {
  const usage = raw.usage;
  const quotaMetrics: VaultQuotaMetric[] = [];
  if (usage?.five_hour) {
    const used = usage.five_hour.pct_used ?? 0;
    const left = clampPct(100 - used);
    quotaMetrics.push({
      key: 'five_hour',
      label: usage.five_hour.title || '5 小时窗口',
      valueText: `${left}%`,
      percentage: left,
      tone: pctToTone(left),
      subText: formatRelativeReset(usage.five_hour.refreshes_at, nowMs),
      showProgress: true,
      tier: 'primary',
      resetAt: usage.five_hour.refreshes_at,
    });
  }
  if (usage?.weekly) {
    const used = usage.weekly.pct_used ?? 0;
    const left = clampPct(100 - used);
    quotaMetrics.push({
      key: 'weekly',
      label: usage.weekly.title || '每周窗口',
      valueText: `${left}%`,
      percentage: left,
      tone: pctToTone(left),
      subText: formatRelativeReset(usage.weekly.refreshes_at, nowMs),
      showProgress: true,
      tier: 'primary',
      resetAt: usage.weekly.refreshes_at,
    });
  }
  if (usage?.overage_credits) {
    const rem = usage.overage_credits.credits_remaining;
    quotaMetrics.push({
      key: 'overage_credits',
      label: usage.overage_credits.title || '扩展 AI 积分',
      valueText: rem != null ? String(rem) : '未知',
      percentage: 0,
      tone: 'neutral',
      subText: usage.overage_credits.use_overage_ai_credits ? '已开启超额使用' : '未开启超额使用',
      showProgress: false,
      tier: 'secondary',
    });
  }

  const alerts: AccountAlertBadge[] = [];
  let authStatus: AccountAuthStatus = 'ok';
  let syncStatus: AccountSyncStatus = 'ok';
  if (raw.pending_oauth) {
    authStatus = 'pending_oauth';
    alerts.push({ key: 'pending_oauth', label: '待授权登录', severity: 'warning', persistent: true });
  } else if (raw.needs_reauth || usage?.status === 'auth_required') {
    authStatus = 'reauth_required';
    alerts.push({
      key: 'reauth_required',
      label: '需重新登录',
      severity: 'danger',
      detail: raw.reauth_reason || usage?.error_message || undefined,
      persistent: true,
    });
  }
  if (usage?.status === 'error') {
    syncStatus = 'error';
    alerts.push({
      key: 'usage_error',
      label: '配额获取失败',
      severity: 'warning',
      detail: usage.error_message || undefined,
      persistent: true,
    });
  } else if (!usage) {
    syncStatus = 'never';
  }

  const detailFields: VaultDetailField[] = [];
  if (raw.gaia_id) detailFields.push({ key: 'gaia_id', label: 'Gaia ID', value: raw.gaia_id, mono: true });
  if (raw.hosted_domain) detailFields.push({ key: 'domain', label: '组织域名', value: raw.hosted_domain });
  if (raw.auth_source) detailFields.push({ key: 'auth_source', label: '认证来源', value: raw.auth_source });
  if (raw.user_alias) detailFields.push({ key: 'alias', label: '客户端别名', value: raw.user_alias });

  const accountEmail = raw.email?.trim() || '';
  const displayName = raw.display_name?.trim() || '';
  const planPres = getPlatformPlanBadge('gemini_desktop', raw, i18n.t);
  const geminiResourceStatus = deriveResourceStatus(quotaMetrics, alerts);
  const geminiQuotaPct = quotaMetrics.find((m) => m.showProgress !== false)?.percentage ?? null;
  const geminiFetchedAt = normalizeEpochMs(usage?.fetched_at);
  const quotaSnapshot = buildQuotaSnapshot({
    authStatus,
    resourceStatus: geminiResourceStatus,
    syncStatus,
    remainingPercent: geminiQuotaPct,
    lastSuccessAt: usage?.status === 'error' ? null : geminiFetchedAt,
    lastAttemptAt: geminiFetchedAt,
    hasCachedData: quotaMetrics.length > 0,
    isStale: usage?.status === 'error',
    errorCode: usage?.status === 'auth_required' ? 'AUTH_REQUIRED' : usage?.status === 'error' ? 'USAGE_ERROR' : null,
    errorMessage: raw.reauth_reason || usage?.error_message || null,
  });

  return {
    id: raw.id,
    platformId: 'gemini_desktop',
    label: accountEmail || displayName || raw.id,
    subLabel: accountEmail && displayName && displayName !== accountEmail ? displayName : undefined,
    planBadge: planPres.label || raw.plan_tier || usage?.user_tier || raw.source_antigravity_plan || undefined,
    planClass: planPres.className,
    planTitle: planPres.title,
    active: activeId === raw.id,
    authStatus,
    resourceStatus: geminiResourceStatus,
    syncStatus,
    quotaSnapshot,
    alerts,
    quotaPct: geminiQuotaPct,
    quotaMetrics,
    footerMeta: usage?.overage_credits?.credits_remaining != null
      ? `扩展积分: ${usage.overage_credits.credits_remaining}`
      : undefined,
    switchedAtText: formatTs(raw.last_switched_at ?? raw.last_used_at),
    provenance: {
      addedSource: raw.auth_source,
      createdAtText: formatTs(raw.created_at),
      lastSyncedAtText: formatTs(raw.updated_at),
      lastRefreshedAtText: formatTs(usage?.fetched_at, true),
      lastSwitchedAtText: formatTs(raw.last_switched_at ?? raw.last_used_at),
      lastError: raw.reauth_reason || usage?.error_message || undefined,
    },
    extras: {
      hostedDomain: raw.hosted_domain || undefined,
      stableAccountId: raw.gaia_id || raw.id,
      userIdText: raw.gaia_id || undefined,
      availableCreditsText: usage?.overage_credits?.credits_remaining != null ? String(usage.overage_credits.credits_remaining) : undefined,
      tags: asStringArray(raw.tags),
      note: raw.note || '',
      hasSensitiveNote: Boolean(raw.has_sensitive_note),
      authAction: raw.needs_reauth ? 'login' : null,
      detailFields,
    },
    capabilities: getPlatformCapabilities('gemini_desktop'),
    source: 'live',
  };
}

export function adaptGenericAccount(
  platformId: PlatformId,
  raw: unknown,
  activeId: string | null,
): UnifiedVaultAccount | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id : '';
  if (!id) return null;

  if (platformId === 'codex') {
    return adaptCodexAccount(raw as CodexAccount, activeId);
  }
  if (platformId === 'antigravity' || platformId === 'antigravity_ide') {
    return adaptAntigravityAccount(raw as Account, platformId, activeId);
  }
  if (platformId === 'gemini_desktop') {
    return adaptGeminiDesktopAccount(raw as GeminiDesktopAccount, activeId);
  }

  const pres = buildGenericPresentation(platformId, raw);
  const quotaMetrics = mapPresentationMetrics(pres, 3);
  const alerts: AccountAlertBadge[] = [];
  let authStatus: AccountAuthStatus = 'ok';
  let syncStatus: AccountSyncStatus = quotaMetrics.length > 0 ? 'ok' : 'never';
  const detailFields: VaultDetailField[] = [];
  let loginProvider: string | undefined;
  let userIdText: string | undefined;
  let addOnExpiryText: string | undefined;

  let claudeAddedSource: string | undefined;
  let claudeApiBaseUrl: string | undefined;
  if (platformId === 'claude_manager') {
    const c = raw as ClaudeAccount;
    if (c.auth_mode === 'api_key') {
      claudeAddedSource =
        c.api_provider_source_tag === 'cc_switch' ? 'CC Switch · API Key' : 'API Key';
      claudeApiBaseUrl = c.api_base_url?.trim() || undefined;
      if (c.api_provider_name?.trim()) {
        detailFields.push({ key: 'api_provider_name', label: '供应商名称', value: c.api_provider_name.trim() });
      }
      if (claudeApiBaseUrl) {
        detailFields.push({ key: 'api_base_url', label: '接口地址', value: claudeApiBaseUrl, mono: true });
      }
      if (c.api_key_field?.trim()) {
        detailFields.push({ key: 'api_key_field', label: 'Key 字段', value: c.api_key_field.trim(), mono: true });
      }
    }
    if (isClaudeSessionInvalid(c)) {
      authStatus = 'reauth_required';
      alerts.push({
        key: 'reauth_required',
        label: '登录已失效',
        severity: 'danger',
        detail: pres?.sublineText || '请重新登录授权',
        persistent: true,
      });
    } else if (c.quota_error?.message) {
      syncStatus = 'error';
      alerts.push({
        key: 'quota_error',
        label: '配额异常',
        severity: 'warning',
        detail: c.quota_error.message,
        persistent: true,
      });
    }
  } else if (platformId === 'cursor') {
    const cp = pres as CursorAccountPresentation | null;
    if (cp?.isBanned) {
      authStatus = 'banned';
      alerts.push({ key: 'banned', label: '账号已封禁', severity: 'danger', persistent: true });
    }
  } else if (platformId === 'kiro') {
    const kp = pres as KiroAccountPresentation | null;
    if (kp) {
      userIdText = kp.userIdText || undefined;
      loginProvider = kp.signedInWithText || undefined;
      addOnExpiryText = kp.addOnExpiryText || undefined;
      if (kp.userIdText) detailFields.push({ key: 'user_id', label: 'User ID', value: kp.userIdText, mono: true });
      if (kp.signedInWithText) detailFields.push({ key: 'provider', label: '登录渠道', value: kp.signedInWithText });
      if (kp.addOnExpiryText) detailFields.push({ key: 'addon_expiry', label: '加量包到期', value: kp.addOnExpiryText });
      if (kp.isBanned) {
        authStatus = 'banned';
        alerts.push({
          key: 'banned',
          label: '账号已封禁',
          severity: 'danger',
          detail: kp.accountStatusReason || undefined,
          persistent: true,
        });
      } else if (kp.hasStatusError) {
        authStatus = 'reauth_required';
        alerts.push({
          key: 'status_error',
          label: '状态异常',
          severity: 'warning',
          detail: kp.accountStatusReason || undefined,
          persistent: true,
        });
      }
    }
  } else if (platformId === 'zed') {
    const z = raw as ZedAccount;
    if (z.has_overdue_invoices === true) {
      alerts.push({
        key: 'overdue',
        label: '存在欠费账单',
        severity: 'danger',
        persistent: true,
      });
    }
  }

  const email = typeof obj.email === 'string' ? obj.email.trim() : '';
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  const presDisplay = pres?.displayName?.trim() || '';
  const label = email || presDisplay || name || `${platformId}-${id.slice(0, 6)}`;
  const secondary = name || (presDisplay && presDisplay !== label ? presDisplay : '');
  const subLabel = secondary && secondary !== label ? secondary : undefined;
  const planBadge =
    pres?.planLabel ||
    (typeof obj.plan_type === 'string' && obj.plan_type ? obj.plan_type : undefined);

  const errObj = obj.quota_error as { message?: string; code?: string; timestamp?: number } | undefined;
  if (typeof obj.quota_query_last_error === 'string' && obj.quota_query_last_error.trim()) {
    syncStatus = 'error';
    alerts.push({
      key: 'quota_error',
      label: '同步异常',
      severity: 'warning',
      detail: obj.quota_query_last_error.trim(),
      persistent: true,
    });
  } else if (errObj?.message && !alerts.some((a) => a.key === 'quota_error')) {
    syncStatus = 'error';
    alerts.push({
      key: 'quota_error',
      label: '同步异常',
      severity: 'warning',
      detail: errObj.message,
      persistent: true,
    });
  }

  const claudeRaw = platformId === 'claude_manager' ? (raw as ClaudeAccount) : null;
  const genericUnsupported =
    Boolean(claudeRaw && (claudeRaw.auth_mode === 'api_key' || claudeRaw.auth_mode === 'desktop_gateway'));
  const claudeQuota = claudeRaw?.quota ?? null;
  const claudeRemainingPct =
    claudeQuota != null
      ? Math.min(
          clampPct(100 - claudeQuota.five_hour_percentage),
          clampPct(100 - claudeQuota.seven_day_percentage),
        )
      : null;
  let genericResourceStatus: AccountResourceStatus;
  if (claudeRaw && !genericUnsupported && claudeQuota != null && claudeRemainingPct !== null) {
    if (alerts.some((a) => a.key === 'overdue')) {
      genericResourceStatus = 'overdue';
    } else if (alerts.some((a) => a.key === 'subscription_expired')) {
      genericResourceStatus = 'expired';
    } else if (claudeRemainingPct <= 0) {
      genericResourceStatus = 'exhausted';
    } else if (claudeRemainingPct <= 20) {
      genericResourceStatus = 'low';
    } else {
      genericResourceStatus = 'healthy';
    }
  } else {
    genericResourceStatus = deriveResourceStatus(quotaMetrics, alerts, {
      unsupported: genericUnsupported,
      unlimited: Boolean(obj.quota_unlimited === true || obj.unlimited === true),
      noWindow: Boolean(obj.quota && typeof obj.quota === 'object' && quotaMetrics.length === 0 && !genericUnsupported),
    });
  }
  // Strictly prefer authoritative success timestamp `usage_updated_at` over legacy `quota_updated_at`.
  const genericSuccessRaw = obj.usage_updated_at ?? obj.quota_updated_at;
  const genericLastSuccessAt = normalizeEpochMs(genericSuccessRaw);
  const genericLastAttemptAt =
    normalizeEpochMs(obj.usage_last_attempt_at ?? errObj?.timestamp) ?? genericLastSuccessAt;
  const genericQuotaPct =
    claudeRemainingPct !== null
      ? claudeRemainingPct
      : quotaMetrics.find((m) => m.showProgress !== false)?.percentage ?? null;
  const genericErrorMessage =
    errObj?.message ||
    (typeof obj.quota_query_last_error === 'string' && obj.quota_query_last_error.trim()
      ? obj.quota_query_last_error.trim()
      : null);
  const genericErrorCode =
    errObj && typeof errObj.code === 'string'
      ? errObj.code
      : authStatus === 'reauth_required'
        ? 'AUTH_REQUIRED'
        : null;
  const quotaSnapshot = buildQuotaSnapshot({
    authStatus,
    resourceStatus: genericResourceStatus,
    syncStatus,
    remainingPercent: genericQuotaPct,
    lastSuccessAt: genericLastSuccessAt,
    lastAttemptAt: genericLastAttemptAt,
    hasCachedData: quotaMetrics.length > 0,
    isStale: Boolean(genericErrorMessage),
    errorCode: genericErrorCode,
    errorMessage: genericErrorMessage,
  });

  return {
    id,
    platformId,
    label,
    subLabel,
    planBadge,
    planClass: pres?.planClass,
    planTitle: pres?.planTitle,
    active: activeId === id,
    ...(claudeRaw && { claudeClient: claudeClientForMode(claudeRaw.auth_mode) }),
    authStatus,
    resourceStatus: genericResourceStatus,
    syncStatus,
    quotaSnapshot,
    alerts,
    quotaPct: genericQuotaPct,
    quotaMetrics,
    footerMeta: pres?.cycleText || pres?.sublineText || claudeApiBaseUrl || undefined,
    switchedAtText: formatTs(obj.last_switched_at ?? obj.last_used),
    provenance: {
      addedSource: claudeAddedSource || (typeof obj.auth_source === 'string' ? obj.auth_source : '账号中心'),
      createdAtText: formatTs(obj.created_at),
      lastSyncedAtText: formatTs(obj.updated_at ?? obj.last_used),
      lastRefreshedAtText: formatTs(genericSuccessRaw, true),
      lastSwitchedAtText: formatTs(obj.last_switched_at ?? obj.last_used),
      lastError: errObj?.message || (typeof obj.quota_query_last_error === 'string' ? obj.quota_query_last_error : undefined),
    },
    extras: {
      stableAccountId: typeof obj.user_id === 'string' ? obj.user_id : id,
      userIdText,
      loginProvider,
      addOnExpiryText,
      tags: asStringArray(obj.tags),
      note: typeof obj.notes === 'string' ? obj.notes : typeof obj.note === 'string' ? obj.note : '',
      authAction: authStatus === 'reauth_required' ? 'login' : null,
      detailFields,
    },
    capabilities: getPlatformCapabilities(platformId),
    source: 'live',
  };
}
