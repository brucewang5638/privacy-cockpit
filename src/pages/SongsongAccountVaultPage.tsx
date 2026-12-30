import { ask } from '@tauri-apps/plugin-dialog';
import { displayError } from '../utils/displayError';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Archive,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  Fingerprint,
  Globe,
  KeyRound,
  LayoutGrid,
  MoreHorizontal,
  Play,
  Plus,
  Radar,
  RefreshCw,
  RotateCw,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { Page } from '../types/navigation';
import { platformPlanBadgeClasses } from '../presentation/platformPlanBadge';
import { useAccountStore } from '../stores/useAccountStore';
import type { PlatformId } from '../types/platform';
import { getPlatformLabel, renderPlatformIcon } from '../utils/platformMeta';
import {
  PROVIDER_PRESETS,
  maskApiKey,
  useVaultAccounts,
  useVaultProviders,
  type CustomProviderItem,
  type VaultAccountItem,
} from '../services/songsongVaultService';
import { discoverLocalTools } from '../services/vault/vaultMigrationService';
import type { VaultScanTabKey } from '../services/vault/vaultScanHelpers';
import type { DiscoveredToolSource } from '../services/vault/vaultTypes';
import {
  auditAccountEgressConsistency,
  makeAccountPrivacyKey,
  useAccountPrivacyStore,
} from '../stores/useAccountPrivacyStore';
import {
  isSocksProxyUrl,
  platformSupportsSocks5,
} from '../services/privacyStatusModel';
import {
  isTauriRuntime,
  listAccountFingerprints,
  type FingerprintProfileView,
} from '../services/privacyShieldService';
import { useSelfPrivacyStore } from '../stores/useSelfPrivacyStore';
import {
  normalizeFingerprintPlatform,
  summarizeAccountFingerprint,
  summarizeAccountNetwork,
  type FingerprintLoadState,
} from '../services/vault/vaultAccountPrivacySummary';
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import { Eli5Tip } from '../components/common/Eli5Tip';
import { Modal } from '../components/ui/Modal';
import { SearchInput } from '../components/ui/SearchInput';
import { Checkbox } from '../components/ui/FormControls';
import {
  AgentUnverifiedBanner,
  AgentVerificationBadge,
} from '../components/common/AgentVerificationBadge';
import { AccountDetailDrawer } from '../components/vault/AccountDetailDrawer';
import {
  AccountMigrationModal,
  type VaultOAuthReauthTarget,
} from '../components/vault/AccountMigrationModal';
import { supportsVaultOAuth } from '../services/vault/vaultOAuthService';
import {
  describeActiveAccountStatus,
  isFlagshipActivePlatform,
  refreshPlatformActiveAccount,
} from '../services/vault/activeAccountStore';
import { filterAndSortVaultAccounts } from '../services/vault/vaultFilterSort';
import {
  supportsVaultWarmup,
  warmupVaultAccounts,
} from '../services/vault/vaultWarmupService';
import {
  AUTO_WARMUP_CHANGED_EVENT,
  getAutoWarmupEnabled,
  getLastAutoWarmupRun,
  setAutoWarmupEnabled,
} from '../services/vault/vaultAutoWarmupService';
import {
  restartPlatformClient,
  supportsClientRestart,
} from '../services/vault/vaultClientRestartService';
import { maskSensitiveValue } from '../utils/privacy';
import { AccountRecycleBinModal } from '../components/AccountRecycleBinModal';
import { SwitchPreflightDialog } from '../components/vault/SwitchPreflightDialog';
import {
  buildSwitchPreflightPlan,
  type SwitchPreflightPlan,
} from '../services/vault/switchPreflightModel';
import type { RecycleBinPlatform } from '../services/accountRecycleBinService';
import './SongsongAccountVaultPage.css';

interface SongsongAccountVaultPageProps {
  platformId: PlatformId | 'all';
  onNavigate?: (page: Page) => void;
}

const DISCOVERY_DISMISSED_KEY = 'songsong.vault.discoveryBannerDismissed.v1';
const OPEN_ADD_EVENT = 'songsong:vault:open-add';
let pendingOpenAddModal = false;

export function requestOpenVaultAddModal(): void {
  pendingOpenAddModal = true;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OPEN_ADD_EVENT));
  }
}

export function SongsongAccountVaultPage({
  platformId,
  onNavigate,
}: SongsongAccountVaultPageProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(new Set());
  const [recyclePlatform, setRecyclePlatform] = useState<RecycleBinPlatform | null>(null);
  const [warmingKey, setWarmingKey] = useState<string | null>(null);
  const [autoWarmupOn, setAutoWarmupOn] = useState<boolean>(getAutoWarmupEnabled);
  const [lastWarmupRun, setLastWarmupRun] = useState(() => getLastAutoWarmupRun());
  const [switchBanner, setSwitchBanner] = useState<{
    platformId: PlatformId;
    platformLabel: string;
    accountLabel: string;
    extraNote?: string;
    restarting?: boolean;
    restarted?: boolean;
  } | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const [preflightPlan, setPreflightPlan] = useState<SwitchPreflightPlan | null>(null);
  const [fingerprints, setFingerprints] = useState<FingerprintProfileView[]>([]);
  const [fpLoadState, setFpLoadState] = useState<FingerprintLoadState>({ status: 'idle' });
  const fingerprintsCountRef = useRef(0);
  useEffect(() => {
    fingerprintsCountRef.current = fingerprints.length;
  }, [fingerprints.length]);
  const refreshFingerprints = useCallback(async (isDisposed?: () => boolean) => {
    if (!isTauriRuntime()) return;
    try {
      const list = await listAccountFingerprints();
      if (isDisposed?.()) return;
      fingerprintsCountRef.current = list.length;
      setFingerprints(list);
      setFpLoadState({ status: 'ready' });
    } catch (err) {
      if (isDisposed?.()) return;
      const msg = displayError(err);
      setFpLoadState({
        status: fingerprintsCountRef.current > 0 ? 'stale' : 'error',
        error: msg,
      });
    }
  }, []);
  const syncFingerprintOnAccountSwitch = useSelfPrivacyStore(
    (s) => s.syncFingerprintOnAccountSwitch,
  );
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [drawerAccount, setDrawerAccount] = useState<VaultAccountItem | null>(null);

  // Tool discovery state (existence-only!)
  const [discoveredTools, setDiscoveredTools] = useState<DiscoveredToolSource[]>([]);
  const [bannerDismissed, setBannerDismissed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(DISCOVERY_DISMISSED_KEY) === '1';
    } catch {
      return false;
    }
  });

  // Migration / Add modal state
  const [migrationOpen, setMigrationOpen] = useState(false);
  const [migrationInitialTab, setMigrationInitialTab] = useState<VaultScanTabKey>('all');
  const [reauthTarget, setReauthTarget] = useState<VaultOAuthReauthTarget | null>(null);

  // Add/edit provider modal state
  const [providerModalOpen, setProviderModalOpen] = useState(false);
  const [editingProviderId, setEditingProviderId] = useState<string | undefined>(undefined);
  const [provName, setProvName] = useState('');
  const [provBaseUrl, setProvBaseUrl] = useState('');
  const [provApiKey, setProvApiKey] = useState('');
  const [provModel, setProvModel] = useState('');
  const [provNotes, setProvNotes] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [provBusy, setProvBusy] = useState(false);

  const accountsApi = useVaultAccounts(platformId);
  const agyAccounts = useAccountStore((state) => state.accounts);
  const [switching, setSwitching] = useState(false);
  const [batch, setBatch] = useState<AbortController | null>(null);
  const [initialized, setInitialized] = useState(false);
  const reloadAccounts = accountsApi.refresh;
  const maskLabel = (value: string) => maskSensitiveValue(value, true);
  const formatAccountLabel = (rowKey: string, value: string) =>
    revealedKeys.has(rowKey) ? value : maskLabel(value);
  const toggleRevealEmail = (rowKey: string) => {
    setRevealedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) next.delete(rowKey);
      else next.add(rowKey);
      return next;
    });
  };

  useEffect(() => {
    const syncAutoWarmup = () => {
      setAutoWarmupOn(getAutoWarmupEnabled());
      setLastWarmupRun(getLastAutoWarmupRun());
    };
    window.addEventListener(AUTO_WARMUP_CHANGED_EVENT, syncAutoWarmup);
    return () => window.removeEventListener(AUTO_WARMUP_CHANGED_EVENT, syncAutoWarmup);
  }, []);

  const handleToggleAutoWarmup = () => {
    const next = !autoWarmupOn;
    setAutoWarmupEnabled(next);
    setAutoWarmupOn(next);
    setNotice({
      text: next
        ? '已开启自动预热：后台监看 5h/7天 额度重置或未启动周期，自动发送随机短问题开始计时。手动预热请点行末「···」。'
        : '已关闭后台自动预热。需要时仍可在行末「···」中手动预热。',
    });
  };

  const openBackupSettings = () => {
    try {
      window.sessionStorage.setItem('songsong.settings.focus', 'backup');
    } catch {
      // Ignore storage errors.
    }
    onNavigate?.('settings');
  };

  const currentRecyclePlatform: RecycleBinPlatform | null =
    platformId === 'codex'
      ? 'codex'
      : platformId === 'antigravity' || platformId === 'antigravity_ide'
        ? 'antigravity'
        : platformId === 'gemini_desktop'
          ? 'gemini_desktop'
          : null;
  const showRecycleButton = platformId === 'all' || currentRecyclePlatform !== null;

  const isRecycleSupported = (pid: PlatformId) =>
    pid === 'codex' ||
    pid === 'antigravity' ||
    pid === 'antigravity_ide' ||
    pid === 'gemini_desktop';

  useEffect(() => {
    let disposed = false;
    setInitialized(false);
    // 进入页面只核对本机状态，用户点刷新才逐个查询额度。
    void reloadAccounts().finally(() => { if (!disposed) setInitialized(true); });
    void refreshFingerprints(() => disposed);
    const reread = () => {
      if (!document.hidden) {
        void reloadAccounts();
        void refreshFingerprints(() => disposed);
      }
    };
    window.addEventListener('focus', reread);
    return () => {
      disposed = true;
      window.removeEventListener('focus', reread);
    };
  }, [refreshFingerprints, reloadAccounts]);
  useEffect(() => () => batch?.abort(), [batch]);
  const providersApi = useVaultProviders(platformId);
  const privacyProfiles = useAccountPrivacyStore((s) => s.profiles);
  const selectAccount = useAgentTreeStore((s) => s.selectAccount);

  // Allow Workbench "添加账号" dynamic primary button to jump straight into the unified scan modal.
  useEffect(() => {
    const openNow = () => {
      pendingOpenAddModal = false;
      setMigrationInitialTab('all');
      setMigrationOpen(true);
    };
    if (pendingOpenAddModal) {
      openNow();
    }
    window.addEventListener(OPEN_ADD_EVENT, openNow);
    return () => window.removeEventListener(OPEN_ADD_EVENT, openNow);
  }, []);

  // Scoped existence-only discovery (never reads credentials!)
  useEffect(() => {
    let active = true;
    discoverLocalTools(platformId)
      .then((list) => {
        if (active) setDiscoveredTools(list);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [platformId]);

  const detectedTools = useMemo(
    () => discoveredTools.filter((d) => d.detected),
    [discoveredTools],
  );
  const detectedMigrationTools = useMemo(
    () => detectedTools.filter((d) => d.category === 'migration_tool'),
    [detectedTools],
  );

  const allVaultItems = accountsApi.items;
  const egressAudit = useMemo(
    () =>
      auditAccountEgressConsistency(
        privacyProfiles,
        allVaultItems.map((a) => ({
          key: makeAccountPrivacyKey(a.platformId, a.id),
          label: a.label,
        })),
      ),
    [allVaultItems, privacyProfiles],
  );

  const effectivePlatform: PlatformId = platformId === 'all' ? 'codex' : platformId;
  const platformTitle =
    platformId === 'all' ? '账号总览' : getPlatformLabel(platformId, t);

  const filteredAccounts = useMemo(
    () =>
      filterAndSortVaultAccounts(accountsApi.items, {
        query,
        statusFilter: 'all',
        planFilter: 'all',
        tagFilter: 'all',
        sortMode: 'default',
      }),
    [accountsApi.items, query],
  );

  const filteredProviders = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return providersApi.providers;
    return providersApi.providers.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.baseUrl.toLowerCase().includes(q) ||
        p.defaultModel.toLowerCase().includes(q),
    );
  }, [providersApi.providers, query]);

  const existingProviderRefs = useMemo(
    () =>
      providersApi.providers.map((p) => ({
        id: p.id,
        platformId: p.platformId,
        name: p.name,
        baseUrl: p.baseUrl,
      })),
    [providersApi.providers],
  );
  const existingAccountRefs = useMemo(
    () =>
      accountsApi.items.map((a) => ({
        id: a.id,
        platformId: a.platformId,
        email: a.subLabel || a.label,
        label: a.label,
        orgId: a.extras.orgId ?? null,
      })),
    [accountsApi.items],
  );

  const dismissBanner = () => {
    setBannerDismissed(true);
    try {
      window.localStorage.setItem(DISCOVERY_DISMISSED_KEY, '1');
    } catch {}
  };

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSelect = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const selectedItems = useMemo(
    () => filteredAccounts.filter((a) => selectedKeys.has(`${a.platformId}:${a.id}`)),
    [filteredAccounts, selectedKeys],
  );

  const handleWarmup = async (targets: VaultAccountItem[], key: string) => {
    const supported = targets.filter(
      (item) =>
        supportsVaultWarmup(item.platformId) &&
        item.authStatus !== 'pending_oauth' &&
        item.authStatus !== 'reauth_required' &&
        item.authStatus !== 'banned' &&
        item.authStatus !== 'disabled',
    );
    if (supported.length === 0) {
      setNotice({
        text: '当前所选账号暂不支持预热或需要先完成授权登录（目前支持 Antigravity / Codex）。',
        error: true,
      });
      return;
    }
    setWarmingKey(key);
    setNotice({ text: `正在发送随机短问题预热 ${supported.length} 个账号…` });
    try {
      const summary = await warmupVaultAccounts(supported);
      for (const item of summary.succeededItems) {
        try {
          await accountsApi.refreshAccount(item);
        } catch {
          // 预热已发出，单号额度刷新失败不覆盖预热结果
        }
      }
      const errDetail = summary.errors.length > 0 ? `（${summary.errors[0]}）` : '';
      setNotice({
        text:
          `预热完成：成功 ${summary.succeeded} 个` +
          (summary.failed ? `，失败 ${summary.failed} 个` : '') +
          (summary.unsupported ? `，跳过不支持 ${summary.unsupported} 个` : '') +
          errDetail,
        error: summary.failed > 0 && summary.succeeded === 0,
      });
    } catch (err) {
      setNotice({ text: `预热失败：${displayError(err)}`, error: true });
    } finally {
      setWarmingKey(null);
    }
  };

  const handleBatchDelete = async () => {
    if (selectedItems.length === 0) return;
    try {
      const recyclable = selectedItems.filter((item) => isRecycleSupported(item.platformId)).length;
      const permanent = selectedItems.length - recyclable;
      const allRecyclable = permanent === 0;
      const confirmed = await ask([
        '将从账号中心移除 ' + selectedItems.length + ' 个账号。不会删除项目文件。',
        recyclable ? recyclable + ' 个可在回收站清空前恢复。' : '',
        permanent ? permanent + ' 个不支持回收站恢复，请先导出备份或确认能重新登录。' : '',
      ].filter(Boolean).join('\n'), { title: '确认批量移除', kind: 'warning', okLabel: '移除', cancelLabel: '取消' });
      if (!confirmed) return;
      await accountsApi.removeMany(selectedItems);
      setSelectedKeys(new Set());
      setNotice({
        text: allRecyclable
          ? `已将 ${selectedItems.length} 个账号移入回收站，可在右上角回收站恢复。`
          : `已移除 ${selectedItems.length} 个账号。`,
      });
    } catch (err) {
      setNotice({ text: `批量移除失败：${displayError(err)}`, error: true });
    }
  };

  const needsReauth = (item: VaultAccountItem): boolean =>
    supportsVaultOAuth(item.platformId) &&
    (item.authStatus === 'pending_oauth' ||
      item.authStatus === 'reauth_required' ||
      item.authStatus === 'verification_required');

  const openReauthorize = (item: VaultAccountItem) => {
    const isAgy = item.platformId === 'antigravity' || item.platformId === 'antigravity_ide';
    const rawAgy = isAgy ? agyAccounts.find((row) => row.id === item.id) : undefined;
    const rawEmail = rawAgy?.email?.trim();
    const fallbackEmail =
      [item.subLabel, item.label].find((v) => typeof v === 'string' && v.includes('@'))?.trim();
    const validationUrl =
      rawAgy?.agy_quota_check?.error?.validation_url?.trim() ||
      rawAgy?.quota_error?.validation_url?.trim() ||
      undefined;
    setDrawerAccount(null);
    setReauthTarget({
      accountId: item.id,
      platformId: item.platformId,
      label: item.label,
      email: rawEmail || fallbackEmail,
      authStatus: item.authStatus,
      validationUrl,
    });
    setMigrationOpen(true);
  };

  const openProviderModal = (item?: CustomProviderItem, presetId?: string) => {
    setShowKey(false);
    if (item) {
      setEditingProviderId(item.id);
      setProvName(item.name);
      setProvBaseUrl(item.baseUrl);
      setProvApiKey('');
      setProvModel(item.defaultModel);
      setProvNotes(item.notes || '');
    } else if (presetId) {
      const preset = PROVIDER_PRESETS.find((p) => p.id === presetId);
      setEditingProviderId(undefined);
      setProvName(preset?.name ?? '');
      setProvBaseUrl(preset?.baseUrl ?? '');
      setProvApiKey('');
      setProvModel(preset?.defaultModel ?? '');
      setProvNotes('');
    } else {
      setEditingProviderId(undefined);
      setProvName('');
      setProvBaseUrl('');
      setProvApiKey('');
      setProvModel('');
      setProvNotes('');
    }
    setProviderModalOpen(true);
  };

  const handleSaveProvider = async () => {
    if (!provName.trim() || !provBaseUrl.trim()) {
      setNotice({ text: '请填写供应商名称和接口地址 (Base URL)。', error: true });
      return;
    }
    setProvBusy(true);
    try {
      await providersApi.saveProvider(effectivePlatform, {
        id: editingProviderId,
        name: provName.trim(),
        baseUrl: provBaseUrl.trim(),
        apiKey: provApiKey.trim(),
        defaultModel: provModel.trim(),
        notes: provNotes.trim(),
      });
      setProviderModalOpen(false);
      setNotice({ text: `已保存供应商「${provName.trim()}」。` });
    } catch (err) {
      setNotice({ text: `保存失败：${displayError(err)}`, error: true });
    } finally {
      setProvBusy(false);
    }
  };

  const fpByKey = useMemo(() => {
    const map = new Map<string, FingerprintProfileView>();
    for (const fp of fingerprints) {
      map.set(fp.accountKey, fp);
    }
    return map;
  }, [fingerprints]);

  const getAccountSummaries = (item: VaultAccountItem) => {
    const pk = makeAccountPrivacyKey(item.platformId, item.id);
    const prof = privacyProfiles[pk];
    const conflict = (egressAudit.policyConflicts.get(pk)?.length ?? 0) > 0;
    const sharedNormal = (egressAudit.sameTestedIpMap.get(pk)?.length ?? 0) > 0 && !conflict;
    const unsupported =
      Boolean(prof?.useCustomProxy && prof?.proxyUrl.trim()) &&
      !platformSupportsSocks5(item.platformId) &&
      isSocksProxyUrl(prof!.proxyUrl);
    const netSummary = summarizeAccountNetwork(prof, { conflict, sharedNormal, unsupported });
    const normFp = normalizeFingerprintPlatform(item.platformId);
    const fpProfile = normFp ? fpByKey.get(`${normFp}:${item.id}`) ?? null : null;
    const fpSummary = summarizeAccountFingerprint(
      item.platformId,
      fpProfile,
      syncFingerprintOnAccountSwitch,
      item.active,
      fpLoadState,
    );
    return { netSummary, fpSummary };
  };

  const handleOpenAccountPrivacy = (
    item: VaultAccountItem,
    targetTab: 'network' | 'fingerprint' = 'network',
  ) => {
    try {
      sessionStorage.setItem('songsong.privacy_open_tab', targetTab);
    } catch {}
    selectAccount(item.platformId, item.id);
    onNavigate?.('privacy-shield');
  };

  const firstAccount = initialized && platformId === 'all' && !accountsApi.items.length &&
    !providersApi.loading && !providersApi.providers.length && !accountsApi.loading && !batch;
  const isRefreshing = switching || accountsApi.loading || providersApi.loading || Boolean(batch);
  const showError = (error: unknown) => setNotice({
    text: displayError(error), error: true,
  });
  const requestSwitchAccount = (item: VaultAccountItem) => {
    if (switching || batch) return;
    if (isFlagshipActivePlatform(item.platformId)) {
      setPreflightPlan(
        buildSwitchPreflightPlan({
          targetAccount: item,
          platformLabel: getPlatformLabel(item.platformId, t),
          activeState: accountsApi.activeStates[item.platformId],
          fingerprintSyncEnabled: syncFingerprintOnAccountSwitch,
        }),
      );
      return;
    }
    void switchAccount(item);
  };

  const switchAccount = async (item: VaultAccountItem) => {
    if (switching || batch) return;
    setSwitching(true);
    setNotice(null);
    setSwitchBanner(null);
    try {
      const result = await accountsApi.switchTo(item);
      // 切号可能创建或复用编号，不能一直显示进入页面时的快照。
      await refreshFingerprints();
      const pfLabel = getPlatformLabel(item.platformId, t);
      if (supportsClientRestart(item.platformId)) {
        setSwitchBanner({
          platformId: item.platformId,
          platformLabel: pfLabel,
          accountLabel: item.label,
          extraNote: result.isWarning ? undefined : result.message || undefined,
        });
        if (result.isWarning && result.message) {
          setNotice({ text: result.message, error: true });
        }
      } else if (result.message) {
        setNotice({ text: result.message, error: result.isWarning });
      } else {
        setNotice({ text: `已切换到「${maskLabel(item.label)}」（${pfLabel}）。` });
      }
    } catch (error) { showError(error); } finally { setSwitching(false); }
  };

  const handleRestartAfterSwitch = async () => {
    if (!switchBanner || switchBanner.restarting) return;
    const target = switchBanner;
    setSwitchBanner((prev) => (prev ? { ...prev, restarting: true, restarted: false } : prev));
    try {
      await restartPlatformClient(target.platformId);
      setSwitchBanner((prev) =>
        prev ? { ...prev, restarting: false, restarted: true } : prev,
      );
      setNotice({ text: `已重启 ${target.platformLabel}。` });
    } catch (err) {
      setSwitchBanner((prev) => (prev ? { ...prev, restarting: false } : prev));
      setNotice({
        text: `重启 ${target.platformLabel} 失败：${displayError(err)}`,
        error: true,
      });
    }
  };

  const refreshAccountList = async (list: VaultAccountItem[]) => {
    if (isRefreshing) return;
    const controller = new AbortController();
    setBatch(controller);
    let updated = 0;
    let failed = 0;
    try {
      await Promise.all([accountsApi.refresh(), providersApi.reload()]);
      // 同平台刷新会重载账号列表，串行处理可避免旧结果覆盖新额度。
      for (const item of list) {
        if (controller.signal.aborted) break;
        setNotice({ text: '正在查询额度（' + (updated + failed + 1) + '/' + list.length + '）' });
        try { await accountsApi.refreshAccount(item); updated++; } catch { failed++; }
      }
      setNotice({ text: (controller.signal.aborted ? '已停止。' : '') + '额度已更新 ' + updated + ' 个。' +
        (failed ? failed + ' 个未更新，请查看账号提示。' : ''), error: failed > 0 });
    } catch (error) { showError(error); } finally { setBatch(null); }
  };
  const refreshVisible = () => refreshAccountList(filteredAccounts);
  const refreshSum = accountsApi.refreshSummary;

  return (
    <div className="dt-page">
      {/* Single Clean Sticky Toolbar */}
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          <span className="ss-vault-title-icon">
            {platformId === 'all' ? (
              <LayoutGrid size={15} />
            ) : (
              renderPlatformIcon(platformId, 16)
            )}
          </span>
          <h1 className="dt-toolbar-title">{platformTitle}</h1>
          {platformId !== 'all' && (
            <AgentVerificationBadge platformId={platformId} variant="pill" />
          )}
          <span className="dt-tag">
            {filteredAccounts.length} 账号 · {filteredProviders.length} 供应商
          </span>
          {!firstAccount && <Eli5Tip text="点刷新图标查看最新额度。点「⋯」查看账号详情、改备注或导出摘要。" />}
        </div>

        <div className="dt-toolbar-right">
          {!firstAccount && <>
          <div className="ss-vault-search">
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder="搜索账号或标签"
              ariaLabel="搜索账号、标签或供应商"
            />
          </div>

          {batch ? <button className="dt-btn" type="button" onClick={() => batch.abort()}>停止查询</button> : accountsApi.loading ? (
            <button
              type="button"
              className="dt-btn"
              onClick={() => accountsApi.cancelRefresh()}
            >
              <Square size={11} aria-hidden="true" />
              <span>
                停止{refreshSum ? ` (${refreshSum.completed}/${refreshSum.total})` : ''}
              </span>
            </button>
          ) : (
            <button
              type="button"
              className="dt-btn"
              disabled={isRefreshing}
              onClick={() => void refreshVisible()}
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>刷新额度</span>
            </button>
          )}
          <button
            type="button"
            className="dt-btn"
            title="前往设置页统一备份或导入全部配置与账号"
            onClick={openBackupSettings}
          >
            <Archive size={13} aria-hidden="true" />
            <span>导出</span>
          </button>
          </>}
          <button
            type="button"
            className="dt-btn-primary"
            style={firstAccount ? { outline: '3px solid var(--dt-accent, #4799ef)', outlineOffset: 3 } : undefined}
            onClick={() => {
              setMigrationInitialTab('all');
              setMigrationOpen(true);
            }}
          >
            <Plus size={13} aria-hidden="true" />
            <span>添加账号</span>
          </button>
        </div>
      </header>

      <div className="dt-body">
        {switchBanner && (
          <div className="ss-switch-banner" role="status">
            <div className="ss-switch-banner-text">
              <Check size={14} className="ss-switch-banner-icon" aria-hidden="true" />
              <span>
                已切换到「<strong>{maskLabel(switchBanner.accountLabel)}</strong>」
                （{switchBanner.platformLabel}）
                {switchBanner.extraNote ? ` · ${switchBanner.extraNote}` : ''}
              </span>
            </div>
            <div className="ss-switch-banner-actions">
              <button
                type="button"
                className="dt-btn-primary"
                disabled={switchBanner.restarting}
                onClick={() => void handleRestartAfterSwitch()}
              >
                <RotateCw
                  size={12}
                  className={switchBanner.restarting ? 'spin' : undefined}
                  aria-hidden="true"
                />
                <span>
                  {switchBanner.restarting
                    ? `正在重启 ${switchBanner.platformLabel}…`
                    : switchBanner.restarted
                      ? `已重启 ${switchBanner.platformLabel}`
                      : `一键重启 ${switchBanner.platformLabel}`}
                </span>
              </button>
              <button
                type="button"
                className="dt-btn-ghost dt-btn-icon"
                onClick={() => setSwitchBanner(null)}
                aria-label="关闭切换提示"
              >
                <X size={13} />
              </button>
            </div>
          </div>
        )}

        {platformId !== 'all' &&
          isFlagshipActivePlatform(platformId) &&
          accountsApi.items.length > 0 &&
          (() => {
            const summary = describeActiveAccountStatus(
              accountsApi.activeStates[platformId],
              accountsApi.items,
            );
            if (summary.status === 'confirmed' || summary.status === 'not_checked') {
              return null;
            }
            const isErr = summary.tone === 'err';
            return (
              <div
                className={`dt-notice${isErr ? ' is-error' : ''}`}
                role={isErr ? 'alert' : 'status'}
              >
                <span>
                  <strong>{summary.shortLabel}</strong> · {summary.detailText}
                </span>
                {summary.status === 'read_error' && (
                  <button
                    type="button"
                    className="dt-btn"
                    onClick={() => void refreshPlatformActiveAccount(platformId)}
                  >
                    重试核对
                  </button>
                )}
              </div>
            );
          })()}

        {(fpLoadState.status === 'error' || fpLoadState.status === 'stale') && (
          <div className={`dt-notice${fpLoadState.status === 'error' ? ' is-error' : ''}`} role="alert">
            <span>
              {fpLoadState.status === 'error'
                ? `设备编号档案读取失败（原档案未被覆盖，当前无法确认设备编号状态）：${fpLoadState.error || '未知错误'}`
                : `设备编号档案最新读取失败，以下暂为历史缓存（${fpLoadState.error || '未知错误'}）`}
            </span>
            <button
              type="button"
              className="dt-btn"
              onClick={() => void refreshFingerprints()}
            >
              重试读取
            </button>
          </div>
        )}

        {notice && (
          <div className={`dt-notice${notice.error ? ' is-error' : ''}`} role="status">
            <span>{notice.text}</span>
            <button
              type="button"
              className="dt-btn-ghost dt-btn-icon"
              onClick={() => setNotice(null)}
              aria-label="关闭提示"
            >
              <X size={13} />
            </button>
          </div>
        )}

        {firstAccount ? (
          <div className="dt-group dt-row">
            <div className="dt-row-info">
              <strong>先添加第一个账号</strong>
              <span className="dt-row-desc">点右上角「添加账号」，登录或导入已有账号。</span>
            </div>
          </div>
        ) : <>
        {platformId !== 'all' && <AgentUnverifiedBanner platformId={platformId} />}

        {/* Dismissible First-Discovery Banner (existence-only, never reads creds!) */}
        {!bannerDismissed && detectedTools.length > 0 && (
          <div className="ss-discover-banner" role="region" aria-label="发现本机 AI 工具">
            <Radar size={15} className="ss-discover-icon" aria-hidden="true" />
            <div className="ss-discover-text">
              <strong>
                发现 {detectedTools.length} 个本机 AI 工具
                {detectedMigrationTools.length > 0
                  ? `（含 ${detectedMigrationTools.map((t) => t.name).join('、')}）`
                  : ''}
              </strong>
              <span>目前只检查了软件是否安装。你同意后才会读取账号。</span>
            </div>
            <button
              type="button"
              className="dt-btn-primary"
              onClick={() => {
                setMigrationInitialTab('migration_tool');
                setMigrationOpen(true);
              }}
            >
              查看迁移来源
            </button>
            <button
              type="button"
              className="dt-btn-ghost dt-btn-icon"
              onClick={dismissBanner}
              aria-label="关闭发现提示"
            >
              <X size={13} />
            </button>
          </div>
        )}

        {/* Batch Action Bar */}
        {selectedItems.length > 0 && (
          <div className="ss-batch-bar">
            <span>已选中 {selectedItems.length} 项</span>
            <button
              type="button"
              className="dt-btn"
              disabled={isRefreshing}
              onClick={() => void refreshAccountList(selectedItems)}
            >
              <RefreshCw size={11} /> 刷新已选 ({selectedItems.length})
            </button>
            <button type="button" className="dt-btn dt-danger" onClick={() => void handleBatchDelete()}>
              <Trash2 size={11} />{' '}
              {selectedItems.every((item) => isRecycleSupported(item.platformId))
                ? '移入回收站'
                : '批量移除'}
            </button>
            <button type="button" className="dt-btn-ghost" onClick={() => setSelectedKeys(new Set())}>
              取消选择
            </button>
          </div>
        )}

        {/* Group 1: Compact Layered Account List (~80px primary row, ZERO truncated data) */}
        <section className="dt-section">
          <div className="dt-section-head ss-vault-sec-head-wrap">
            <h2 className="dt-section-label">账号列表 ({filteredAccounts.length})</h2>
            {(platformId === 'all' || supportsVaultWarmup(platformId)) && (
              <div
                className="ss-auto-warmup-toggle"
                title="开启后后台监看 5h/7天 额度重置或未启动周期，自动发送随机短问题触发计时；手动预热请点行末「···」"
              >
                <span className="ss-auto-warmup-label">
                  自动预热
                  {autoWarmupOn && lastWarmupRun?.count ? (
                    <span className="ss-auto-warmup-meta">
                      （上次触发 {lastWarmupRun.count} 个）
                    </span>
                  ) : null}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={autoWarmupOn}
                  aria-label="开启或关闭后台自动预热"
                  className="dt-switch"
                  onClick={handleToggleAutoWarmup}
                />
              </div>
            )}
          </div>

          {filteredAccounts.length > 0 ? (
            <div className="dt-group ss-acc-list">
              {filteredAccounts.map((item) => {
                const rowKey = `${item.platformId}:${item.id}`;
                const { netSummary, fpSummary } = getAccountSummaries(item);

                const primaryMetrics = item.quotaMetrics.filter((m) => m.tier === 'primary');
                const secondaryMetrics = item.quotaMetrics.filter((m) => m.tier === 'secondary');
                const hasInlineMeta =
                  item.extras.resetCreditsAvailable != null ||
                  Boolean(item.extras.teamName);
                const hasExpandableMetrics = secondaryMetrics.length > 0;
                const isExpanded = expandedKeys.has(rowKey);

                return (
                  <article
                    key={rowKey}
                    className={`ss-acc-item${item.active ? ' is-active' : ''}`}
                  >
                    {/* Layer 1: Always-visible ~80px compact row */}
                    <div className="ss-acc-row">
                      <div className="ss-acc-id-col">
                        <div className="ss-acc-id-top">
                          <Checkbox
                            checked={selectedKeys.has(rowKey)}
                            onChange={() => toggleSelect(rowKey)}
                            aria-label={`选择 ${maskLabel(item.label)}`}
                          />
                          <button
                            type="button"
                            className={`ss-acc-name ss-acc-name-btn${revealedKeys.has(rowKey) ? ' is-revealed' : ''}`}
                            title={revealedKeys.has(rowKey) ? '点击隐藏邮箱' : '点击显示完整邮箱'}
                            onClick={() => toggleRevealEmail(rowKey)}
                          >
                            {formatAccountLabel(rowKey, item.label)}
                          </button>
                          {platformId === 'all' && (
                            <AgentVerificationBadge platformId={item.platformId} variant="compact" />
                          )}
                          {item.active ? (
                            <span className="ss-acc-pill is-ok">当前</span>
                          ) : item.selectedInApp &&
                            item.localIdentityStatus &&
                            item.localIdentityStatus !== 'confirmed' ? (
                            <span
                              className="dt-tag"
                              title="应用内上次选择的账号；当前本机配置未确认为此账号"
                            >
                              上次选择
                            </span>
                          ) : null}
                          {item.syncStatus === 'error' && <span className="dt-tag">额度待确认</span>}
                          {item.planBadge && (
                            <span
                              className={`ss-acc-plan-badge ${platformPlanBadgeClasses(item.platformId, item.planClass || 'unknown')}`}
                              title={item.planTitle || item.planBadge}
                            >
                              {item.planBadge}
                            </span>
                          )}
                        </div>

                        {/* Persistent severe alerts NEVER hidden in overflow menus */}
                        {item.alerts.length > 0 && (
                          <div className="ss-acc-alerts">
                            {item.alerts.slice(0, 2).map((al) => {
                              const isAuthAlert =
                                needsReauth(item) &&
                                (al.key === 'pending_oauth' ||
                                  al.key === 'reauth_required' ||
                                  al.key === 'verify_required');
                              return isAuthAlert ? (
                                <button
                                  key={al.key}
                                  type="button"
                                  className={`ss-acc-alert-badge is-${al.severity}`}
                                  style={{ cursor: 'pointer', border: 'none' }}
                                  title={`${al.detail || al.label} · 点击立即授权`}
                                  onClick={() => openReauthorize(item)}
                                >
                                  <AlertTriangle size={9} aria-hidden="true" />
                                  {al.label}
                                </button>
                              ) : al.key === 'quota_error' ? (
                                <button
                                  key={al.key}
                                  type="button"
                                  className={`ss-acc-alert-badge is-${al.severity}`}
                                  style={{ cursor: 'pointer', border: 'none' }}
                                  title={`${al.detail || al.label} · 点击查看诊断详情`}
                                  onClick={() => setDrawerAccount(item)}
                                >
                                  <AlertTriangle size={9} aria-hidden="true" />
                                  {al.label}
                                </button>
                              ) : (
                                <span
                                  key={al.key}
                                  className={`ss-acc-alert-badge is-${al.severity}`}
                                  title={al.detail || al.label}
                                >
                                  <AlertTriangle size={9} aria-hidden="true" />
                                  {al.label}
                                </span>
                              );
                            })}
                          </div>
                        )}

                        <div className="ss-acc-id-meta">
                          {platformId === 'all' && (
                            <span className="ss-acc-pf-tag">
                              {getPlatformLabel(item.platformId, t)}
                            </span>
                          )}
                          <span
                            className="ss-acc-meta-time"
                            title={
                              `上次切换 ${item.switchedAtText || '未知'}` +
                              (item.quotaSnapshot.lastAttemptAt
                                ? ` · 上次尝试 ${new Date(item.quotaSnapshot.lastAttemptAt).toLocaleString()}`
                                : '')
                            }
                          >
                            {item.provenance.lastRefreshedAtText
                              ? `额度更新 ${item.provenance.lastRefreshedAtText}${
                                  item.quotaSnapshot.freshness === 'stale' ||
                                  item.quotaSnapshot.refreshStatus === 'failed'
                                    ? '（历史缓存）'
                                    : ''
                                }`
                              : item.quotaSnapshot.resourceStatus === 'unsupported'
                                ? '暂不支持额度查询'
                                : '额度待更新'}
                          </span>
                        </div>

                        {item.footerMeta && (
                          <div className="ss-acc-id-foot" title={item.footerMeta}>
                            {item.footerMeta}
                          </div>
                        )}
                      </div>

                      {/* Column 2: Primary quota strip */}
                      <div className="ss-acc-quota-col">
                        {item.quotaGroups && item.quotaGroups.length > 0 ? (
                          <div className="ss-acc-families-compact">
                            {item.quotaGroups.slice(0, 2).map((group) => (
                              <div className="ss-acc-family-row" key={group.family + group.label}>
                                <div className="ss-acc-family-label">
                                  <span>{group.label}</span>
                                </div>
                                <div className="ss-acc-family-wins">
                                  {group.windows.map((win) => (
                                    <div className="ss-q-mini" key={win.id}>
                                      <div className="ss-q-top">
                                        <span className="ss-q-label">
                                          <span>{win.period}</span>
                                          {win.resetText && (
                                            <span className="ss-q-inline-sub" title={win.resetText}>
                                              {win.resetText}
                                            </span>
                                          )}
                                        </span>
                                        <span className={`ss-q-val is-${win.tone}`}>
                                          {win.blockedByWeekly ? '阻断' : `${win.percentage}%`}
                                        </span>
                                      </div>
                                      <div className="ss-q-track">
                                        <div
                                          className={`ss-q-fill is-${win.tone}`}
                                          style={{ width: `${win.blockedByWeekly ? 0 : win.percentage}%` }}
                                        />
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : primaryMetrics.length > 0 ? (
                          <div className="ss-acc-metrics-compact">
                            {primaryMetrics.map((m) => (
                              <div className="ss-q-cell" key={m.key}>
                                <div className="ss-q-top">
                                  <span className="ss-q-label">
                                    <span className="ss-q-label-text">{m.label}</span>
                                    {m.tag && <span className="ss-q-tag">{m.tag}</span>}
                                  </span>
                                  <span className={`ss-q-val is-${m.tone}`}>{m.valueText}</span>
                                </div>
                                {m.showProgress !== false && (
                                  <div className="ss-q-track">
                                    <div
                                      className={`ss-q-fill is-${m.tone}`}
                                      style={{ width: `${m.percentage}%` }}
                                    />
                                  </div>
                                )}
                                {m.subText && (
                                  <span className="ss-q-sub" title={m.subText}>
                                    {m.subText}
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        ) : item.quotaSnapshot.resourceStatus === 'unlimited' ? (
                          <span className="ss-q-sub">无限额度</span>
                        ) : item.quotaSnapshot.resourceStatus === 'unsupported' ? (
                          <span className="ss-q-sub">当前平台暂不支持额度查询</span>
                        ) : item.quotaSnapshot.resourceStatus === 'no_window' ? (
                          <span className="ss-q-sub">当前账号无对应时间窗口</span>
                        ) : (
                          <span className="ss-q-sub">点右侧刷新按钮查看最新额度</span>
                        )}

                        {/* Layer 2 trigger: inline expand for ALL remaining metrics */}
                        {(hasInlineMeta || hasExpandableMetrics) && (
                          <div className="ss-acc-more-bar">
                            <span className="ss-q-sub">
                              {item.extras.resetCreditsAvailable != null
                                ? `重置次数 ${item.extras.resetCreditsAvailable}`
                                : ''}
                              {item.extras.resetCreditsAvailable != null && item.extras.teamName ? ' · ' : ''}
                              {item.extras.teamName || ''}
                            </span>
                            {hasExpandableMetrics && (
                              <button
                                type="button"
                                className="ss-acc-expand-btn"
                                onClick={() => toggleExpand(rowKey)}
                              >
                                <span>
                                  {isExpanded
                                    ? '收起'
                                    : `展开其余 ${secondaryMetrics.length} 项`}
                                </span>
                                {isExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Column 3: IP Status Pill + Actions + Layer 3 Drawer Trigger */}
                      <div className="ss-acc-act-col">
                        <div className="ss-acc-action-btns">
                        <button
                          type="button"
                          className={`ss-acc-ip-pill ss-acc-summary-pill ${netSummary.tone}`}
                          onClick={() => handleOpenAccountPrivacy(item, 'network')}
                          title={`${netSummary.detailText}（点击直达网络出口配置）`}
                        >
                          <Globe size={10} aria-hidden="true" />
                          <span>{netSummary.shortText}</span>
                        </button>
                        {fpSummary.supported && (
                          <button
                            type="button"
                            className={`ss-acc-ip-pill ss-acc-summary-pill ${fpSummary.tone}`}
                            onClick={() => handleOpenAccountPrivacy(item, 'fingerprint')}
                            title={`${fpSummary.detailText}（点击直达设备指纹配置）`}
                          >
                            <Fingerprint size={10} aria-hidden="true" />
                            <span>{fpSummary.shortText}</span>
                          </button>
                        )}
                        </div>

                        <div className="ss-acc-action-btns">
                          {item.active ? (
                            <>
                              <span className="dt-status ss-acc-using" data-state="safe">
                                <Check size={11} />
                                <span>使用中</span>
                              </span>
                              {needsReauth(item) && (
                                <button
                                  type="button"
                                  className="dt-btn"
                                  disabled={Boolean(batch) || switching}
                                  onClick={() => openReauthorize(item)}
                                >
                                  <ExternalLink size={10} aria-hidden="true" />
                                  <span>{item.authStatus === 'pending_oauth' ? '去授权' : '重新授权'}</span>
                                </button>
                              )}
                            </>
                          ) : needsReauth(item) ? (
                            <button
                              type="button"
                              className="dt-btn-primary"
                              disabled={Boolean(batch) || switching}
                              onClick={() => openReauthorize(item)}
                            >
                              <ExternalLink size={10} aria-hidden="true" />
                              <span>{item.authStatus === 'pending_oauth' ? '去授权' : '重新授权'}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="dt-btn-primary"
                              disabled={Boolean(batch) || switching}
                              onClick={() => requestSwitchAccount(item)}
                            >
                              <Play size={10} aria-hidden="true" />
                              <span>切换</span>
                            </button>
                          )}

                          <button
                            type="button"
                            className="dt-btn dt-btn-icon"
                            disabled={Boolean(batch) || item.syncStatus === 'syncing'}
                            title={item.syncStatus === 'syncing' ? '额度刷新中' : '刷新本账号额度'}
                            aria-label={`刷新 ${maskLabel(item.label)} 额度`}
                            onClick={() => {
                              setNotice(null);
                              accountsApi.refreshAccount(item).catch((err) => {
                                const base = displayError(err);
                                const isAgy =
                                  item.platformId === 'antigravity' ||
                                  item.platformId === 'antigravity_ide';
                                const agyDetail = isAgy
                                  ? useAccountStore
                                      .getState()
                                      .accounts.find((row) => row.id === item.id)
                                      ?.agy_quota_check?.error?.detail?.trim()
                                  : undefined;
                                setNotice({
                                  text: agyDetail ? `${base} 可在账号详情中查看原因。` : base,
                                  error: true,
                                });
                              });
                            }}
                          >
                            <RefreshCw size={11} />
                          </button>
                          <button
                            type="button"
                            className="dt-btn dt-btn-icon"
                            title="查看账号详情和操作"
                            aria-label={`更多操作 ${maskLabel(item.label)}`}
                            onClick={() => setDrawerAccount(item)}
                          >
                            <MoreHorizontal size={12} />
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Layer 2: Inline expanded secondary quota & extra metrics */}
                    {isExpanded && hasExpandableMetrics && (
                      <div className="ss-acc-expanded">
                        <div className="ss-acc-metrics-compact">
                          {secondaryMetrics.map((m) => (
                            <div className="ss-q-cell" key={m.key}>
                              <div className="ss-q-top">
                                <span className="ss-q-label">
                                  <span className="ss-q-label-text">{m.label}</span>
                                  {m.tag && <span className="ss-q-tag">{m.tag}</span>}
                                </span>
                                <span className={`ss-q-val is-${m.tone}`}>{m.valueText}</span>
                              </div>
                              {m.showProgress !== false && (
                                <div className="ss-q-track">
                                  <div
                                    className={`ss-q-fill is-${m.tone}`}
                                    style={{ width: `${m.percentage}%` }}
                                  />
                                </div>
                              )}
                              {m.subText && <span className="ss-q-sub">{m.subText}</span>}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="dt-group">
              <div className="dt-row ss-vault-inline-empty">
                <span className="ss-vault-inline-text">
                  还没有 {platformTitle} 账号。点「添加账号」查找本机账号。
                </span>
                <div className="ss-vault-inline-actions">
                  <button
                    type="button"
                    className="dt-btn-primary"
                    onClick={() => {
                      setMigrationInitialTab('all');
                      setMigrationOpen(true);
                    }}
                  >
                    <Plus size={13} />
                    <span>添加账号</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Group 2: Custom Model Providers (DPAPI-backed, never auto-activated) */}
        <section className="dt-section">
          <div className="dt-section-head">
            <h2 className="dt-section-label">自定义供应商 ({filteredProviders.length})</h2>
            <button type="button" className="dt-btn-ghost" onClick={() => openProviderModal()}>
              <Plus size={12} aria-hidden="true" />
              <span>添加供应商</span>
            </button>
          </div>

          <div className="dt-group">
            {filteredProviders.length > 0 ? (
              filteredProviders.map((prov) => {
                const mappingCount = Object.keys(prov.modelMapping ?? {}).length;
                return (
                  <div className="dt-row" key={prov.id}>
                    <div className="dt-row-info">
                      <span className="dt-row-label ss-vault-row-title">
                        <span>{prov.name}</span>
                        {platformId === 'all' && (
                          <span className="dt-tag">{getPlatformLabel(prov.platformId, t)}</span>
                        )}
                        {prov.defaultModel && <span className="dt-tag">{prov.defaultModel}</span>}
                        {mappingCount > 0 && <span className="dt-tag">映射 {mappingCount}</span>}
                        {prov.source === 'cc_switch' && <span className="dt-tag">CC Switch</span>}
                        <span className="dt-tag">
                          {prov.hasApiKeyStored ? '密钥已加密' : '未保存密钥'}
                        </span>
                      </span>
                      <span className="dt-row-mono">
                        {prov.baseUrl} · {prov.apiKeyMasked || maskApiKey(prov.apiKey)}
                      </span>
                    </div>
                    <div className="dt-row-control">
                      {prov.active ? (
                        <span className="dt-status" data-state="safe">
                          <Check size={13} />
                          <span>已启用</span>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="dt-btn"
                          onClick={() => {
                            void providersApi
                              .setActiveProvider(prov)
                              .then(async () => {
                                await accountsApi.refresh();
                                setNotice({ text: `已启用并切换到「${prov.name}」。` });
                              })
                              .catch((err) => {
                                setNotice({
                                  text: `启用失败：${displayError(err)}`,
                                  error: true,
                                });
                              });
                          }}
                        >
                          设为当前
                        </button>
                      )}
                      <button type="button" className="dt-btn" onClick={() => openProviderModal(prov)}>
                        编辑
                      </button>
                      <button
                        type="button"
                        className="dt-btn dt-btn-icon"
                        title="删除供应商"
                        aria-label={`删除 ${prov.name}`}
                        onClick={() => void providersApi.removeProvider(prov)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="dt-row ss-vault-inline-empty">
                <span className="ss-vault-inline-text">
                  可从 CC Switch 导入，也可选择下面的模板。
                </span>
                <div className="ss-vault-inline-actions">
                  {PROVIDER_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="dt-btn"
                      onClick={() => openProviderModal(undefined, preset.id)}
                    >
                      {preset.label}
                    </button>
                  ))}
                  <button type="button" className="dt-btn-primary" onClick={() => openProviderModal()}>
                    <Plus size={13} />
                    <span>手动添加</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
        </>}

        {showRecycleButton && (
          <details className="ss-recycle-footer">
            <summary className="ss-recycle-footer-summary">
              <Trash2 size={12} aria-hidden="true" />
              <span>回收站</span>
              <span className="ss-recycle-footer-hint">查看并恢复已删除的账号</span>
            </summary>
            <div className="ss-recycle-footer-body">
              {currentRecyclePlatform ? (
                <button
                  type="button"
                  className="dt-btn"
                  onClick={() => setRecyclePlatform(currentRecyclePlatform)}
                >
                  <Trash2 size={12} aria-hidden="true" />
                  <span>打开 {platformTitle} 回收站</span>
                </button>
              ) : (
                (
                  [
                    ['codex', 'Codex 回收站'],
                    ['antigravity', 'Antigravity 回收站'],
                    ['gemini_desktop', 'Gemini Desktop 回收站'],
                  ] as Array<[RecycleBinPlatform, string]>
                ).map(([pid, label]) => (
                  <button
                    key={pid}
                    type="button"
                    className="dt-btn"
                    onClick={() => setRecyclePlatform(pid)}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                ))
              )}
            </div>
          </details>
        )}
      </div>

      {/* Layer 3 Detail Drawer */}
      {(() => {
        const resolvedDrawerAccount =
          drawerAccount &&
          (allVaultItems.find(
            (row) => row.id === drawerAccount.id && row.platformId === drawerAccount.platformId,
          ) ??
            drawerAccount);
        const drawerSummaries = resolvedDrawerAccount
          ? getAccountSummaries(resolvedDrawerAccount)
          : null;
        return (
      <AccountDetailDrawer
        account={resolvedDrawerAccount}
        onClose={() => setDrawerAccount(null)}
        onSwitch={(acc) => {
          setDrawerAccount(null);
          requestSwitchAccount(acc);
        }}
        onRefresh={(acc) => {
          accountsApi.refreshAccount(acc).catch(showError);
        }}
        onRefreshSubscription={(acc) => {
          accountsApi
            .refreshSubscription(acc)
            .then(() => setNotice({ text: '已刷新订阅信息。' }))
            .catch((err) => setNotice({ text: displayError(err), error: true }));
        }}
        onOpenPrivacy={(acc) => handleOpenAccountPrivacy(acc, 'network')}
        onOpenNetwork={(acc) => handleOpenAccountPrivacy(acc, 'network')}
        onOpenFingerprint={(acc) => handleOpenAccountPrivacy(acc, 'fingerprint')}
        networkSummary={drawerSummaries?.netSummary}
        fingerprintSummary={drawerSummaries?.fpSummary}
        maskText={maskLabel}
        warmingUp={Boolean(drawerAccount && warmingKey === `${drawerAccount.platformId}:${drawerAccount.id}`)}
        onWarmup={(acc) => {
          if (supportsVaultWarmup(acc.platformId)) {
            void handleWarmup([acc], `${acc.platformId}:${acc.id}`);
          }
        }}
        onReauthorize={(acc) => {
          if (supportsVaultOAuth(acc.platformId)) openReauthorize(acc);
        }}
        onOpenBackupSettings={openBackupSettings}
        onDelete={(acc) => {
          accountsApi
            .remove(acc)
            .then(() => {
              setDrawerAccount(null);
              if (isRecycleSupported(acc.platformId)) {
                setNotice({ text: '已移入回收站，可在页面底部「回收站」恢复。' });
              }
            })
            .catch((err) => setNotice({ text: displayError(err), error: true }));
        }}
        onSaveTags={accountsApi.updateTags}
        onSaveNote={accountsApi.updateNote}
      />
        );
      })()}

      {/* Immediate Unified Scan & Selective Import Modal */}
      <AccountMigrationModal
        open={migrationOpen}
        scopeAgent={platformId}
        platformId={effectivePlatform}
        platformTitle={platformTitle}
        discoveredTools={discoveredTools}
        existingProviders={existingProviderRefs}
        existingAccounts={existingAccountRefs}
        initialTab={migrationInitialTab}
        reauthTarget={reauthTarget}
        onClose={() => {
          setMigrationOpen(false);
          setReauthTarget(null);
        }}
        onRefreshDiscoveredTools={async () => {
          const list = await discoverLocalTools(platformId);
          setDiscoveredTools(list);
          return list;
        }}
        onImportLocal={accountsApi.importFromLocal}
        onImportExtension={accountsApi.importAntigravityExtension}
        onImportJson={accountsApi.importFromJson}
        onAddApiKey={accountsApi.addApiKeyAccount}
        onStartOAuth={accountsApi.startOAuth}
        onAfterImport={async () => {
          await accountsApi.refresh();
          await providersApi.reload();
        }}
      />

      {/* Recycle Bin Modal (codex / antigravity / gemini_desktop) */}
      {preflightPlan && (
        <SwitchPreflightDialog
          plan={preflightPlan}
          submitting={switching}
          onCancel={() => setPreflightPlan(null)}
          onConfirm={() => {
            const target = preflightPlan.targetAccount;
            setPreflightPlan(null);
            void switchAccount(target);
          }}
        />
      )}
      {recyclePlatform && (
        <AccountRecycleBinModal
          platform={recyclePlatform}
          maskAccountText={maskLabel}
          onClose={() => setRecyclePlatform(null)}
          onRestored={async () => {
            await accountsApi.refresh();
            setNotice({ text: '账号已从回收站恢复。' });
          }}
        />
      )}

      {/* Custom Provider Modal */}
      <Modal
        open={providerModalOpen}
        title={editingProviderId ? '编辑供应商' : '添加自定义供应商'}
        size="sm"
        busy={provBusy}
        onClose={() => setProviderModalOpen(false)}
        footer={
          <>
            <button type="button" className="dt-btn" onClick={() => setProviderModalOpen(false)}>
              取消
            </button>
            <button
              type="button"
              className="dt-btn-primary"
              disabled={provBusy}
              onClick={() => void handleSaveProvider()}
            >
              {provBusy ? '保存中…' : '保存供应商'}
            </button>
          </>
        }
      >
        <div className="ss-vault-presets">
          <span className="ss-vault-presets-label">选择模板</span>
          {PROVIDER_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="dt-btn"
              onClick={() => {
                setProvName(preset.name);
                setProvBaseUrl(preset.baseUrl);
                setProvModel(preset.defaultModel);
              }}
            >
              {preset.label}
            </button>
          ))}
        </div>

        <div className="ss-vault-form">
          <label className="ss-vault-field">
            <span>供应商名称</span>
            <input
              type="text"
              className="dt-input"
              value={provName}
              onChange={(e) => setProvName(e.target.value)}
              placeholder="例如：DeepSeek"
            />
          </label>

          <label className="ss-vault-field">
            <span>接口地址（Base URL）</span>
            <input
              type="text"
              className="dt-input dt-input-mono"
              value={provBaseUrl}
              onChange={(e) => setProvBaseUrl(e.target.value)}
              placeholder="https://api.deepseek.com/v1"
            />
          </label>

          <label className="ss-vault-field">
            <span>API 密钥（Windows 加密保存）</span>
            <div className="ss-vault-key-row">
              <KeyRound size={13} className="ss-vault-key-icon" aria-hidden="true" />
              <input
                type={showKey ? 'text' : 'password'}
                className="dt-input dt-input-mono"
                style={{ flex: 1, paddingLeft: 28 }}
                value={provApiKey}
                onChange={(e) => setProvApiKey(e.target.value)}
                placeholder={editingProviderId ? '留空保留原密钥' : 'sk-...'}
              />
              <button
                type="button"
                className="dt-btn dt-btn-icon"
                onClick={() => setShowKey((v) => !v)}
                aria-label={showKey ? '隐藏密钥' : '显示密钥'}
              >
                {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
            </div>
          </label>

          <label className="ss-vault-field">
            <span>默认模型名（选填）</span>
            <input
              type="text"
              className="dt-input dt-input-mono"
              value={provModel}
              onChange={(e) => setProvModel(e.target.value)}
              placeholder="例如：deepseek-chat"
            />
          </label>

          <label className="ss-vault-field">
            <span>备注（选填）</span>
            <input
              type="text"
              className="dt-input"
              value={provNotes}
              onChange={(e) => setProvNotes(e.target.value)}
              placeholder="例如：主力中转线路"
            />
          </label>
        </div>
      </Modal>
    </div>
  );
}
