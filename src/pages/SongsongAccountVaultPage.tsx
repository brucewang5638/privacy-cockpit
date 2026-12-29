import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  LayoutGrid,
  MoreHorizontal,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import type { Page } from '../types/navigation';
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
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import { Eli5Tip } from '../components/common/Eli5Tip';
import {
  AgentUnverifiedBanner,
  AgentVerificationBadge,
} from '../components/common/AgentVerificationBadge';
import { AccountDetailDrawer } from '../components/vault/AccountDetailDrawer';
import { AccountMigrationModal } from '../components/vault/AccountMigrationModal';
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

function downloadTextFile(filename: string, content: string) {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function SongsongAccountVaultPage({
  platformId,
  onNavigate,
}: SongsongAccountVaultPageProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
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

  const filteredAccounts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return accountsApi.items;
    return accountsApi.items.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        (a.subLabel && a.subLabel.toLowerCase().includes(q)) ||
        (a.planBadge && a.planBadge.toLowerCase().includes(q)) ||
        a.extras.tags.some((tg) => tg.toLowerCase().includes(q)),
    );
  }, [accountsApi.items, query]);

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

  const handleBatchExport = () => {
    if (selectedItems.length === 0) return;
    const json = accountsApi.exportSafeJson(selectedItems);
    downloadTextFile(`songsong-accounts-safe-${Date.now()}.json`, json);
    setNotice({ text: `已安全导出 ${selectedItems.length} 个账号摘要（不含密码与 Token）。` });
  };

  const handleBatchDelete = async () => {
    if (selectedItems.length === 0) return;
    try {
      await accountsApi.removeMany(selectedItems);
      setSelectedKeys(new Set());
      setNotice({ text: `已移除 ${selectedItems.length} 个账号。` });
    } catch (err) {
      setNotice({ text: `批量移除失败：${err instanceof Error ? err.message : String(err)}`, error: true });
    }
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
      setNotice({ text: `保存失败：${err instanceof Error ? err.message : String(err)}`, error: true });
    } finally {
      setProvBusy(false);
    }
  };

  const handleOpenAccountPrivacy = (item: VaultAccountItem) => {
    selectAccount(item.platformId, item.id);
    onNavigate?.('privacy-shield');
  };

  const renderFamilyIcon = (family: 'gemini' | 'claude' | 'carbon' | 'other') => {
    if (family === 'gemini' || family === 'carbon') return renderPlatformIcon('gemini_desktop', 13);
    if (family === 'claude') return renderPlatformIcon('claude_manager', 13);
    return <LayoutGrid size={12} />;
  };

  const isRefreshing = accountsApi.loading || providersApi.loading;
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
          <Eli5Tip text="主行保持约 80px 紧凑展示核心额度与严重告警，点「展开」查看全部其余配额，点「⋯」打开详情抽屉管理标签、备注、来源追溯与安全导出。" />
        </div>

        <div className="dt-toolbar-right">
          <div className="ss-vault-search">
            <Search size={12} className="ss-vault-search-icon" aria-hidden="true" />
            <input
              type="text"
              className="dt-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索账号、标签或供应商…"
              aria-label="搜索账号、标签或供应商"
            />
          </div>

          {accountsApi.loading ? (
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
              onClick={() => {
                void accountsApi.refresh();
                void providersApi.reload();
              }}
            >
              <RefreshCw size={13} aria-hidden="true" />
              <span>刷新</span>
            </button>
          )}

          <button
            type="button"
            className="dt-btn-primary"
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
              <span>仅检测工具存在，绝不自动读取登录凭据。点击右侧按需授权预览与迁移。</span>
            </div>
            <button
              type="button"
              className="dt-btn-primary ss-acc-btn-sm"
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
            <button type="button" className="dt-btn ss-acc-btn-sm" onClick={handleBatchExport}>
              <Download size={11} /> 安全导出 JSON
            </button>
            <button type="button" className="dt-btn ss-acc-btn-sm ss-btn-danger" onClick={() => void handleBatchDelete()}>
              <Trash2 size={11} /> 批量移除
            </button>
            <button type="button" className="dt-btn-ghost ss-acc-btn-sm" onClick={() => setSelectedKeys(new Set())}>
              取消选择
            </button>
          </div>
        )}

        {/* Group 1: Compact Layered Account List (~80px primary row, ZERO truncated data) */}
        <section className="dt-section">
          <div className="dt-section-head">
            <h2 className="dt-section-label">账号列表 ({filteredAccounts.length})</h2>
            <button
              type="button"
              className="dt-btn-ghost"
              onClick={() => {
                setMigrationInitialTab('all');
                setMigrationOpen(true);
              }}
            >
              <Plus size={12} aria-hidden="true" />
              <span>添加 / 迁移</span>
            </button>
          </div>

          {filteredAccounts.length > 0 ? (
            <div className="dt-group ss-acc-list">
              {filteredAccounts.map((item) => {
                const rowKey = `${item.platformId}:${item.id}`;
                const pk = makeAccountPrivacyKey(item.platformId, item.id);
                const prof = privacyProfiles[pk];
                const conflict = (egressAudit.policyConflicts.get(pk)?.length ?? 0) > 0;
                const sharedNormal = (egressAudit.sameTestedIpMap.get(pk)?.length ?? 0) > 0 && !conflict;
                const unsupported =
                  Boolean(prof?.useCustomProxy && prof?.proxyUrl.trim()) &&
                  !platformSupportsSocks5(item.platformId) &&
                  isSocksProxyUrl(prof!.proxyUrl);
                const verified = Boolean(prof?.clientConnectionVerified);
                const ipPillClass =
                  conflict || unsupported
                    ? 'is-err'
                    : verified
                      ? 'is-ok'
                      : sharedNormal
                        ? 'is-info'
                        : 'is-muted';
                const ipPillText = unsupported
                  ? '配置异常'
                  : conflict
                    ? '策略冲突'
                    : verified
                      ? '已验证'
                      : sharedNormal
                        ? '共用出口'
                        : prof?.useCustomProxy && prof?.proxyUrl.trim()
                          ? '待验证'
                          : '网络策略';

                const primaryMetrics = item.quotaMetrics.filter((m) => m.tier === 'primary');
                const secondaryMetrics = item.quotaMetrics.filter((m) => m.tier === 'secondary');
                const hasExtras =
                  secondaryMetrics.length > 0 ||
                  item.extras.resetCreditsAvailable != null ||
                  Boolean(item.extras.teamName);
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
                          <input
                            type="checkbox"
                            className="ss-acc-check"
                            checked={selectedKeys.has(rowKey)}
                            onChange={() => toggleSelect(rowKey)}
                            aria-label={`选择 ${item.label}`}
                          />
                          <span className="ss-acc-name" title={item.label}>
                            {item.label}
                          </span>
                          {platformId === 'all' && (
                            <AgentVerificationBadge platformId={item.platformId} variant="compact" />
                          )}
                          {item.active && <span className="ss-acc-pill is-ok">当前</span>}
                          {item.planBadge && (
                            <span className="ss-acc-pill is-plan" title={item.planTitle}>
                              {item.planBadge}
                            </span>
                          )}
                        </div>

                        {/* Persistent severe alerts NEVER hidden in overflow menus */}
                        {item.alerts.length > 0 && (
                          <div className="ss-acc-alerts">
                            {item.alerts.slice(0, 2).map((al) => (
                              <span
                                key={al.key}
                                className={`ss-acc-alert-badge is-${al.severity}`}
                                title={al.detail || al.label}
                              >
                                <AlertTriangle size={9} aria-hidden="true" />
                                {al.label}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="ss-acc-id-meta">
                          {platformId === 'all' && (
                            <span className="ss-acc-pf-tag">
                              {getPlatformLabel(item.platformId, t)}
                            </span>
                          )}
                          <span className="ss-acc-meta-time" title={`切换时间：${item.switchedAtText || '暂无'}`}>
                            <Clock size={10} aria-hidden="true" />
                            <span>{item.switchedAtText || '暂无切换'}</span>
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
                                  {renderFamilyIcon(group.family)}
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
                        ) : (
                          <span className="ss-q-sub">点击右侧刷新按钮拉取实时配额</span>
                        )}

                        {/* Layer 2 trigger: inline expand for ALL remaining metrics */}
                        {hasExtras && (
                          <div className="ss-acc-more-bar">
                            <span className="ss-q-sub">
                              {item.extras.resetCreditsAvailable != null
                                ? `重置次数 ${item.extras.resetCreditsAvailable}`
                                : ''}
                              {item.extras.resetCreditsAvailable != null && item.extras.teamName ? ' · ' : ''}
                              {item.extras.teamName || ''}
                            </span>
                            <button
                              type="button"
                              className="ss-acc-expand-btn"
                              onClick={() => toggleExpand(rowKey)}
                            >
                              <span>
                                {isExpanded
                                  ? '收起'
                                  : `展开其余 ${secondaryMetrics.length || 1} 项`}
                              </span>
                              {isExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                            </button>
                          </div>
                        )}
                      </div>

                      {/* Column 3: IP Status Pill + Actions + Layer 3 Drawer Trigger */}
                      <div className="ss-acc-act-col">
                        <button
                          type="button"
                          className={`ss-acc-ip-pill ${ipPillClass}`}
                          onClick={() => handleOpenAccountPrivacy(item)}
                          title="点击配置本账号网络出口策略与隐私"
                        >
                          <ShieldCheck size={10} aria-hidden="true" />
                          <span>{ipPillText}</span>
                        </button>

                        <div className="ss-acc-action-btns">
                          {item.active ? (
                            <span className="dt-status ss-acc-using" data-state="safe">
                              <Check size={11} />
                              <span>使用中</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              className="dt-btn-primary ss-acc-btn-sm"
                              onClick={() => {
                                accountsApi.switchTo(item).catch((err) =>
                                  setNotice({ text: String(err), error: true }),
                                );
                              }}
                            >
                              <Play size={10} aria-hidden="true" />
                              <span>切换</span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="dt-btn dt-btn-icon ss-acc-icon-sm"
                            title="刷新本账号额度"
                            aria-label={`刷新 ${item.label} 额度`}
                            onClick={() => {
                              accountsApi.refreshAccount(item).catch((err) =>
                                setNotice({ text: String(err), error: true }),
                              );
                            }}
                          >
                            <RefreshCw size={11} />
                          </button>
                          <button
                            type="button"
                            className="dt-btn dt-btn-icon ss-acc-icon-sm"
                            title="查看完整详情、标签、备注与操作"
                            aria-label={`更多操作 ${item.label}`}
                            onClick={() => setDrawerAccount(item)}
                          >
                            <MoreHorizontal size={12} />
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Layer 2: Inline expanded secondary quota & extra metrics */}
                    {isExpanded && (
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
                  当前暂无真实 {platformTitle} 账号，点击「添加账号」立即扫描本机 App、CLI、插件扩展与第三方工具。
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
                          {prov.hasApiKeyStored ? 'Key 已 DPAPI 加密' : '未存 Key'}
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
                                  text: `启用失败：${err instanceof Error ? err.message : String(err)}`,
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
                  暂无自定义供应商。可从 CC Switch 迁移，或点模板快速添加：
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
      </div>

      {/* Layer 3 Detail Drawer */}
      <AccountDetailDrawer
        account={drawerAccount}
        onClose={() => setDrawerAccount(null)}
        onSwitch={(acc) => {
          accountsApi.switchTo(acc).catch((err) => setNotice({ text: String(err), error: true }));
          setDrawerAccount(null);
        }}
        onRefresh={(acc) => {
          accountsApi.refreshAccount(acc).catch((err) => setNotice({ text: String(err), error: true }));
        }}
        onRefreshSubscription={(acc) => {
          accountsApi
            .refreshSubscription(acc)
            .then(() => setNotice({ text: '已刷新订阅信息。' }))
            .catch((err) => setNotice({ text: String(err), error: true }));
        }}
        onOpenPrivacy={handleOpenAccountPrivacy}
        onExportSafe={(acc) => {
          downloadTextFile(
            `songsong-${acc.platformId}-${acc.id}-safe.json`,
            accountsApi.exportSafeJson([acc]),
          );
          setNotice({ text: '已安全导出账号摘要（不含密码与 Token）。' });
        }}
        onDelete={(acc) => {
          accountsApi
            .remove(acc)
            .then(() => setDrawerAccount(null))
            .catch((err) => setNotice({ text: String(err), error: true }));
        }}
        onSaveTags={accountsApi.updateTags}
        onSaveNote={accountsApi.updateNote}
      />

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
        onClose={() => setMigrationOpen(false)}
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

      {/* Custom Provider Modal */}
      {providerModalOpen && (
        <div
          className="ss-vault-backdrop"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setProviderModalOpen(false);
          }}
        >
          <div className="ss-vault-modal" role="dialog" aria-modal="true" aria-label="配置自定义供应商">
            <div className="ss-vault-modal-head">
              <strong>{editingProviderId ? '编辑供应商' : '添加自定义供应商'}</strong>
              <button
                type="button"
                className="ss-drawer-close"
                onClick={() => setProviderModalOpen(false)}
                aria-label="关闭"
              >
                <X size={14} />
              </button>
            </div>

            <div className="ss-vault-modal-body">
              <div className="ss-vault-presets">
                <span className="ss-vault-presets-label">一键套用：</span>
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
                  <span>API Key（桌面端使用 Windows DPAPI 加密保存，不落明文）</span>
                  <div className="ss-vault-key-row">
                    <KeyRound size={13} className="ss-vault-key-icon" aria-hidden="true" />
                    <input
                      type={showKey ? 'text' : 'password'}
                      className="dt-input dt-input-mono"
                      style={{ flex: 1, paddingLeft: 28 }}
                      value={provApiKey}
                      onChange={(e) => setProvApiKey(e.target.value)}
                      placeholder={editingProviderId ? '留空表示保留原有已加密 Key' : 'sk-...'}
                    />
                    <button
                      type="button"
                      className="dt-btn dt-btn-icon"
                      onClick={() => setShowKey((v) => !v)}
                      aria-label={showKey ? '隐藏 Key' : '显示 Key'}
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

                <div className="ss-vault-modal-foot">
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
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
