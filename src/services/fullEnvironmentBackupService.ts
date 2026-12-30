import { invoke } from '@tauri-apps/api/core';
import {
  exportDataTransferBundle,
  importDataTransferJson,
  type DataTransferBundle,
} from './dataTransferService';
import {
  useAccountPrivacyStore,
  type AccountPrivacyProfile,
} from '../stores/useAccountPrivacyStore';
import { useSelfPrivacyStore, type RetentionDays } from '../stores/useSelfPrivacyStore';
import {
  getGlobalOAuthBrowserMode,
  setGlobalOAuthBrowserMode,
  type OAuthBrowserMode,
} from './vault/vaultOAuthService';
import {
  getAutoWarmupEnabled,
  setAutoWarmupEnabled,
} from './vault/vaultAutoWarmupService';
import {
  getMascotPerchEnabled,
  getMascotQuiet,
  setMascotPerchEnabled,
  setMascotQuiet,
} from '../components/mascot/mascotStore';
import { changeLanguage, getCurrentLanguage } from '../i18n';
import { isTauriRuntime, saveAccountEgressPolicy } from './privacyShieldService';

export interface PrivacyCockpitBackupExtras {
  accountPrivacyProfiles?: Record<string, AccountPrivacyProfile>;
  selfPrivacy?: {
    retentionDays?: RetentionDays;
    syncFingerprintOnAccountSwitch?: boolean;
    basicUsageStatsEnabled?: boolean;
    localSemanticAnalysisEnabled?: boolean;
  };
  oauthBrowserMode?: OAuthBrowserMode;
  autoWarmupEnabled?: boolean;
  mascot?: {
    quiet?: boolean;
    perchEnabled?: boolean;
  };
  ambient?: unknown;
  language?: string;
  generalPaths?: Record<string, unknown>;
}

export interface FullEnvironmentBackupBundle extends DataTransferBundle {
  privacy_cockpit_extras?: PrivacyCockpitBackupExtras;
}

export interface FullEnvironmentBackupPreview {
  valid: true;
  exportedAt?: string;
  accountCount: number;
  platformCount: number;
  hasConfig: boolean;
  hasPrivacyExtras: boolean;
  formatLabel: string;
}

export interface FullEnvironmentImportResult {
  importedAccountCount: number;
  restoredConfig: boolean;
  restoredPrivacyExtras: boolean;
  warnings: string[];
}

const VALID_RETENTION_DAYS = new Set<RetentionDays>([7, 30, 90, 180]);
const VALID_OAUTH_MODES = new Set<OAuthBrowserMode>([
  'default_browser',
  'incognito_browser',
  'incognito_window',
]);

function countAccountsInSection(accountsSection: unknown): {
  accountCount: number;
  platformCount: number;
} {
  if (!accountsSection || typeof accountsSection !== 'object') {
    return { accountCount: 0, platformCount: 0 };
  }
  const obj = accountsSection as Record<string, unknown>;
  const platforms = obj.platforms;
  if (!platforms || typeof platforms !== 'object') {
    return { accountCount: 0, platformCount: 0 };
  }
  let accountCount = 0;
  let platformCount = 0;
  for (const val of Object.values(platforms as Record<string, unknown>)) {
    if (Array.isArray(val) && val.length > 0) {
      platformCount += 1;
      accountCount += val.length;
    } else if (val && typeof val === 'object') {
      const inner = (val as { accounts?: unknown }).accounts;
      if (Array.isArray(inner) && inner.length > 0) {
        platformCount += 1;
        accountCount += inner.length;
      }
    }
  }
  return { accountCount, platformCount };
}

export function inspectFullEnvironmentBackup(jsonText: string): FullEnvironmentBackupPreview {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('文件不是有效的 JSON 格式。');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('备份文件内容结构不受支持。');
  }
  const obj = parsed as Record<string, unknown>;
  const schema = typeof obj.schema === 'string' ? obj.schema : '';

  if (schema === 'cockpit-tools.data-transfer' || ('sections' in obj && ('accounts' in obj || 'config' in obj))) {
    const { accountCount, platformCount } = countAccountsInSection(obj.accounts);
    return {
      valid: true,
      exportedAt: typeof obj.exported_at === 'string' ? obj.exported_at : undefined,
      accountCount,
      platformCount,
      hasConfig: Boolean(obj.config),
      hasPrivacyExtras: Boolean(obj.privacy_cockpit_extras && typeof obj.privacy_cockpit_extras === 'object'),
      formatLabel: '全部配置与账号备份',
    };
  }

  if (obj.platforms && typeof obj.platforms === 'object') {
    const { accountCount, platformCount } = countAccountsInSection(obj);
    return {
      valid: true,
      exportedAt: typeof obj.exported_at === 'string' ? obj.exported_at : undefined,
      accountCount,
      platformCount,
      hasConfig: false,
      hasPrivacyExtras: false,
      formatLabel: '多平台账号备份',
    };
  }

  if (obj.paths && typeof obj.paths === 'object') {
    return {
      valid: true,
      exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : undefined,
      accountCount: 0,
      platformCount: 0,
      hasConfig: true,
      hasPrivacyExtras: false,
      formatLabel: '旧版设置文件',
    };
  }

  throw new Error('未识别的备份文件格式，请选择 Privacy Cockpit 导出的 JSON 备份。');
}

export async function exportFullEnvironmentBackup(): Promise<{
  json: string;
  filename: string;
  accountCount: number;
  platformCount: number;
}> {
  const baseBundle = await exportDataTransferBundle(
    { includeAccounts: true, includeConfig: true },
    'backup',
  );

  let ambient: unknown = null;
  try {
    const rawAmbient = typeof window !== 'undefined' ? window.localStorage.getItem('songsong.ambient.v1') : null;
    if (rawAmbient) ambient = JSON.parse(rawAmbient);
  } catch {
    ambient = null;
  }

  let generalPaths: Record<string, unknown> | undefined;
  if (isTauriRuntime()) {
    try {
      const cfg = await invoke<Record<string, unknown>>('get_general_config');
      if (cfg && typeof cfg === 'object') {
        generalPaths = {
          codex_app_path: cfg.codex_app_path ?? '',
          claude_app_path: cfg.claude_app_path ?? '',
          cursor_app_path: cfg.cursor_app_path ?? '',
          antigravity_app_path: cfg.antigravity_app_path ?? '',
          windsurf_app_path: cfg.windsurf_app_path ?? '',
        };
      }
    } catch {
      generalPaths = undefined;
    }
  }

  const selfState = useSelfPrivacyStore.getState();
  const extras: PrivacyCockpitBackupExtras = {
    accountPrivacyProfiles: { ...useAccountPrivacyStore.getState().profiles },
    selfPrivacy: {
      retentionDays: selfState.retentionDays,
      syncFingerprintOnAccountSwitch: selfState.syncFingerprintOnAccountSwitch,
      basicUsageStatsEnabled: selfState.basicUsageStatsEnabled,
      localSemanticAnalysisEnabled: selfState.localSemanticAnalysisEnabled,
    },
    oauthBrowserMode: getGlobalOAuthBrowserMode(),
    autoWarmupEnabled: getAutoWarmupEnabled(),
    mascot: {
      quiet: getMascotQuiet(),
      perchEnabled: getMascotPerchEnabled(),
    },
    ambient,
    language: getCurrentLanguage(),
    generalPaths,
  };

  const fullBundle: FullEnvironmentBackupBundle = {
    ...baseBundle,
    privacy_cockpit_extras: extras,
  };
  const { accountCount, platformCount } = countAccountsInSection(fullBundle.accounts);
  const date = new Date().toISOString().slice(0, 10);
  return {
    json: JSON.stringify(fullBundle, null, 2),
    filename: `privacy-cockpit-full-backup-${date}.json`,
    accountCount,
    platformCount,
  };
}

export async function applyPrivacyCockpitExtras(
  extras: PrivacyCockpitBackupExtras,
): Promise<boolean> {
  if (!extras || typeof extras !== 'object') return false;

  if (extras.accountPrivacyProfiles && typeof extras.accountPrivacyProfiles === 'object') {
    const store = useAccountPrivacyStore.getState();
    for (const profile of Object.values(extras.accountPrivacyProfiles)) {
      if (!profile || !profile.platformId || !profile.accountId) continue;
      store.updateProfile(profile.platformId, profile.accountId, profile.accountLabel || profile.accountId, {
        networkPolicy: profile.networkPolicy,
        useCustomProxy: Boolean(profile.useCustomProxy),
        proxyUrl: typeof profile.proxyUrl === 'string' ? profile.proxyUrl : '',
        telemetryBlocked: profile.telemetryBlocked ?? true,
      });
      if (isTauriRuntime() && profile.proxyUrl) {
        await saveAccountEgressPolicy({
          platformId: profile.platformId,
          accountId: profile.accountId,
          accountLabel: profile.accountLabel || profile.accountId,
          networkPolicy: profile.networkPolicy,
          useCustomProxy: Boolean(profile.useCustomProxy),
          proxyUrl: profile.proxyUrl,
        }).catch(() => {});
      }
    }
  }

  if (extras.selfPrivacy && typeof extras.selfPrivacy === 'object') {
    const selfStore = useSelfPrivacyStore.getState();
    if (
      extras.selfPrivacy.retentionDays &&
      VALID_RETENTION_DAYS.has(extras.selfPrivacy.retentionDays)
    ) {
      selfStore.setPref('retentionDays', extras.selfPrivacy.retentionDays);
    }
    if (typeof extras.selfPrivacy.syncFingerprintOnAccountSwitch === 'boolean') {
      selfStore.setPref(
        'syncFingerprintOnAccountSwitch',
        extras.selfPrivacy.syncFingerprintOnAccountSwitch,
      );
    }
    if (
      typeof extras.selfPrivacy.basicUsageStatsEnabled === 'boolean' &&
      typeof extras.selfPrivacy.localSemanticAnalysisEnabled === 'boolean'
    ) {
      const wantOn =
        extras.selfPrivacy.basicUsageStatsEnabled &&
        extras.selfPrivacy.localSemanticAnalysisEnabled;
      if (wantOn && isTauriRuntime()) {
        await selfStore.setUnifiedLocalAnalytics(true).catch(() => {});
      }
    }
  }

  if (extras.oauthBrowserMode && VALID_OAUTH_MODES.has(extras.oauthBrowserMode)) {
    setGlobalOAuthBrowserMode(extras.oauthBrowserMode);
  }
  if (typeof extras.autoWarmupEnabled === 'boolean') {
    setAutoWarmupEnabled(extras.autoWarmupEnabled);
  }
  if (extras.mascot && typeof extras.mascot === 'object') {
    if (typeof extras.mascot.quiet === 'boolean') {
      setMascotQuiet(extras.mascot.quiet);
    }
    if (typeof extras.mascot.perchEnabled === 'boolean') {
      setMascotPerchEnabled(extras.mascot.perchEnabled);
    }
  }
  if (extras.ambient != null && typeof window !== 'undefined') {
    try {
      window.localStorage.setItem('songsong.ambient.v1', JSON.stringify(extras.ambient));
    } catch {
      // Ignore storage errors.
    }
  }
  if (extras.language === 'zh-cn' || extras.language === 'zh-CN' || extras.language === 'en' || extras.language === 'en-US') {
    const normalized = extras.language.toLowerCase().startsWith('zh') ? 'zh-cn' : 'en';
    await changeLanguage(normalized).catch(() => {});
  }
  if (extras.generalPaths && typeof extras.generalPaths === 'object' && isTauriRuntime()) {
    try {
      const existing = await invoke<Record<string, unknown>>('get_general_config');
      await invoke('save_general_config', {
        config: {
          ...existing,
          ...extras.generalPaths,
        },
      });
    } catch {
      // Ignore path sync failures on incompatible hosts.
    }
  }

  return true;
}

export async function importFullEnvironmentBackup(
  jsonText: string,
): Promise<FullEnvironmentImportResult> {
  const preview = inspectFullEnvironmentBackup(jsonText);
  const parsed = JSON.parse(jsonText) as FullEnvironmentBackupBundle & {
    paths?: Record<string, unknown>;
    mascotQuiet?: boolean;
    language?: string;
  };

  if (preview.formatLabel === '旧版设置文件') {
    if (parsed.paths && isTauriRuntime()) {
      const existing = await invoke<Record<string, unknown>>('get_general_config').catch(() => ({}));
      await invoke('save_general_config', { config: { ...existing, ...parsed.paths } });
    }
    if (typeof parsed.mascotQuiet === 'boolean') {
      setMascotQuiet(parsed.mascotQuiet);
    }
    if (parsed.language === 'zh-cn' || parsed.language === 'en') {
      await changeLanguage(parsed.language).catch(() => {});
    }
    return {
      importedAccountCount: 0,
      restoredConfig: true,
      restoredPrivacyExtras: false,
      warnings: [],
    };
  }

  const includeAccounts = preview.accountCount > 0 || Boolean(parsed.accounts) || preview.formatLabel === '多平台账号备份';
  const includeConfig = preview.hasConfig;
  const transferRes = await importDataTransferJson(jsonText, {
    includeAccounts,
    includeConfig,
  });

  const restoredPrivacyExtras = parsed.privacy_cockpit_extras
    ? await applyPrivacyCockpitExtras(parsed.privacy_cockpit_extras)
    : false;

  return {
    importedAccountCount: transferRes.imported_account_count,
    restoredConfig: Boolean(transferRes.config_result) || includeConfig,
    restoredPrivacyExtras,
    warnings: transferRes.warnings,
  };
}
