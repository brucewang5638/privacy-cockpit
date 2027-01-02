import { readSoftwarePaths, saveSoftwarePaths } from './softwarePaths';
import {
  DATA_TRANSFER_SCHEMA, DATA_TRANSFER_VERSION, prepareBackupConfig,
  exportDataTransferBundle,
  importDataTransferJson,
  type DataTransferBundle,
} from './dataTransferService';
import {
  useAccountPrivacyStore,
  type AccountPrivacyProfile,
} from '../stores/privacy/useAccountPrivacyStore';
import { useSelfPrivacyStore, type RetentionDays } from '../stores/privacy/useSelfPrivacyStore';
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
import { restoreAccountPolicy } from './accountPolicyRestore';
import { isTauriRuntime } from './privacyShieldService';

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

function countPlatformAccounts(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (!value || typeof value !== 'object') return 0;

  // 受管备份把平台内容放在 exported_data。能读到列表时优先数实际条目，
  // 只有采用平台自定义对象格式时才回退到导出时记录的数量。
  const section = value as Record<string, unknown>;
  const payload = section.exported_data ?? section.data ?? section.accounts;
  if (Array.isArray(payload)) return payload.length;
  if (!payload || typeof payload !== 'object') return 0;
  const nested = (payload as Record<string, unknown>).accounts;
  if (Array.isArray(nested)) return nested.length;
  const count = section.account_count;
  return typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? count : 0;
}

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
    const count = countPlatformAccounts(val);
    if (count > 0) {
      platformCount += 1;
      accountCount += count;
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

  if (schema === DATA_TRANSFER_SCHEMA) {
    if (obj.version !== DATA_TRANSFER_VERSION) throw new Error('备份版本不受支持。');
    const sections = obj.sections as Partial<DataTransferBundle['sections']> | undefined;
    if ((sections?.accounts && !obj.accounts) || (!obj.accounts && !obj.config)) {
      throw new Error('备份内容不完整，请重新选择文件。');
    }
    if (sections?.config || obj.config !== undefined) {
      try {
        prepareBackupConfig(obj.config);
      } catch {
        throw new Error('备份配置缺失或格式错误，未写入账号和配置。请重新选择完整的备份。');
      }
    }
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
      generalPaths = await readSoftwarePaths();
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
  warnings: string[] = [],
  restoredIds?: ReadonlyMap<string, ReadonlyMap<string, string>>,
): Promise<boolean> {
  if (!extras || typeof extras !== 'object') return false;

  const before = warnings.length;
  if (extras.accountPrivacyProfiles && typeof extras.accountPrivacyProfiles === 'object') {
    let incomplete = 0;
    for (const profile of Object.values(extras.accountPrivacyProfiles)) {
      if (!profile?.platformId || !profile.accountId) { incomplete++; continue; }
      const target = restoredIds ? restoredIds.get(profile.platformId)?.get(profile.accountId) : profile.accountId;
      if (!target) { incomplete++; continue; }
      try {
        await restoreAccountPolicy(profile.platformId, target, profile.accountLabel || target, {
          networkPolicy: profile.networkPolicy, useCustomProxy: profile.useCustomProxy ?? false,
          proxyUrl: profile.proxyUrl ?? '', telemetryBlocked: profile.telemetryBlocked ?? true,
        });
      } catch {
        incomplete++;
      }
    }
    if (incomplete) warnings.push(incomplete + ' 项账号网络或隐私设置未确认恢复，请核对本机代理与授权。');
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
      if (isTauriRuntime()) {
        if (extras.selfPrivacy.basicUsageStatsEnabled !== extras.selfPrivacy.localSemanticAnalysisEnabled) {
          warnings.push('统计开关不一致，已保留本机授权，请手动核对。');
        } else if (selfStore.basicUsageStatsEnabled !== wantOn || selfStore.localSemanticAnalysisEnabled !== wantOn) {
          const result = await selfStore.setUnifiedLocalAnalytics(wantOn);
          if (!result.ok) warnings.push('统计授权未恢复，请在本机重新核对。');
        }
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
      warnings.push('界面偏好未保存，请检查本机存储。');
    }
  }
  if (extras.language === 'zh-cn' || extras.language === 'zh-CN' || extras.language === 'en' || extras.language === 'en-US') {
    const normalized = extras.language.toLowerCase().startsWith('zh') ? 'zh-cn' : 'en';
    await changeLanguage(normalized).catch(() => { warnings.push('语言设置未恢复。'); });
  }
  if (extras.generalPaths && typeof extras.generalPaths === 'object' && isTauriRuntime()) {
    try {
      await saveSoftwarePaths(extras.generalPaths);
    } catch {
      warnings.push('软件路径未恢复，请在设置中检查并重新保存。');
    }
  }

  return warnings.length === before;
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
      await saveSoftwarePaths(parsed.paths);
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
  // 关联表只在这次恢复中有效，避免把失败账号的网络设置写入本机同名账号。
  const restoredIds = new Map<string, ReadonlyMap<string, string>>();
  const transferRes = await importDataTransferJson(jsonText, {
    onRestoredIds: (platform, ids) => restoredIds.set(platform, ids),
    includeAccounts,
    includeConfig,
  });

  const warnings: string[] = transferRes.warnings.map(warning => ({
    cli_paths_kept_local: '已保留本机 Codex CLI 和 Node 路径。如需更改，请在本机重新选择程序。',
    accounts_section_missing: '备份缺少账号部分。',
    config_section_missing: '备份缺少配置部分。',
  })[warning]);
  const accounts = transferRes.account_result;
  const config = transferRes.config_result;
  // 只汇报数量。平台导入器的原始异常可能含路径、账号和认证信息。
  if (accounts?.platform_failed_count || transferRes.imported_account_count < preview.accountCount) {
    warnings.push('预计 ' + preview.accountCount + ' 个账号，实际导入 ' + transferRes.imported_account_count +
      ' 个，' + (accounts?.platform_failed_count ?? 0) + ' 个平台报告失败。请核对缺失账号。');
  }
  if (config?.unresolved_account_ref_count) warnings.push(config.unresolved_account_ref_count + ' 个账号关联未恢复。');
  if (config?.disabled_task_count) warnings.push(config.disabled_task_count + ' 个任务已停用，请先核对关联账号。');
  const restoredPrivacyExtras = parsed.privacy_cockpit_extras
    ? await applyPrivacyCockpitExtras(parsed.privacy_cockpit_extras, warnings, includeAccounts ? restoredIds : undefined)
    : false;

  return {
    importedAccountCount: transferRes.imported_account_count,
    restoredConfig: config?.applied === true,
    restoredPrivacyExtras,
    warnings,
  };
}
