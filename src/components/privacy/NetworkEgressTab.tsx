import { displayError } from '../../utils/displayError';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FolderSearch,
  Globe,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import type { PlatformId } from '../../types/platform';
import { getPlatformLabel, renderPlatformIcon } from '../../utils/platformMeta';
import { maskAccountLabel } from '../../utils/privacy';
import {
  discoverLocalClashProfiles,
  getGlobalProxyConfig,
  inspectHostProxyEnv,
  isTauriRuntime,
  observeClientConnections,
  readLocalClashProfile,
  saveGlobalProxyConfig,
  testEgressIp,
  verifyDnsPath,
  verifyKillSwitch,
  type DnsPathVerifyReport,
  type EgressIpTestResult,
  type HostProxyConflictReport,
  type KillSwitchVerifyReport,
  type LocalClashProfileCandidate,
  type ProcessEgressObserveReport,
  type RunningClientWarning,
} from '../../services/privacyShieldService';
import {
  bindProxyCatalog,
  catalogErrorKey,
  getProxyCatalog,
  importProxyCatalog,
  refreshProxyCatalog,
  removeProxyCatalog,
  type ProxyCatalog,
  type ProxyCatalogSource,
} from '../../services/codexProxyCatalogService';
import {
  engineInstallActive,
  getCodexProxyEngineStatus,
  installCodexProxyEngine,
  type EngineInstallStatus,
} from '../../services/codexProxyEngineService';
import { defaultProxySelections } from '../../utils/codexProxySelection';
import { testCodexAccountProxy } from '../../services/codexAccountProxyService';
import { antigravityProxyApi, type AntigravityProxyView } from '../../services/antigravityProxyService';
import { providerAccountProxyApi } from '../../services/platformAccountProxyApi';
import { useCodexAccountStore } from '../../stores/accounts/useCodexAccountStore';
import { useVaultAccounts } from '../../services/songsongVaultService';
import {
  isProviderProxyPlatform,
  PROXY_ACCOUNT_PLATFORMS,
  type ProxyAccountPlatform,
} from '../../utils/proxyManagementNavigation';

type EgressMode = 'follow_host' | 'per_account';
const EGRESS_MODE_STORAGE_KEY = 'songsong.egress_mode.v1';

export interface DemoAccountRowInput {
  platformId: PlatformId;
  accountId: string;
  label: string;
  egressLabel: string;
}

interface NetworkEgressTabProps {
  selectedAgent: PlatformId | 'all';
  runningClients?: RunningClientWarning[];
  demoObserveReport?: ProcessEgressObserveReport | null;
  demoBackendConnected?: boolean;
  demoAccounts?: DemoAccountRowInput[];
  onObserveUpdated?: (obs: ProcessEgressObserveReport | null) => void;
  onNotice: (text: string, error?: boolean) => void;
}

interface UnifiedAccountRow {
  platformId: ProxyAccountPlatform | PlatformId;
  accountId: string;
  label: string;
  sourceId: string;
  itemId: string;
  currentNodeLabel: string;
}

function normalizeProxyUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

function loadSavedMode(): EgressMode {
  try {
    if (typeof window === 'undefined') return 'follow_host';
    const raw = window.localStorage.getItem(EGRESS_MODE_STORAGE_KEY);
    return raw === 'per_account' ? 'per_account' : 'follow_host';
  } catch {
    return 'follow_host';
  }
}

function saveMode(mode: EgressMode): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(EGRESS_MODE_STORAGE_KEY, mode);
    }
  } catch {}
}

export function NetworkEgressTab({
  selectedAgent,
  runningClients = [],
  demoObserveReport = null,
  demoBackendConnected = false,
  demoAccounts,
  onObserveUpdated,
  onNotice,
}: NetworkEgressTabProps) {
  const { t } = useTranslation();
  const tauriLive = isTauriRuntime();

  const [mode, setMode] = useState<EgressMode>(loadSavedMode);
  const [hostEnv, setHostEnv] = useState<HostProxyConflictReport | null>(null);
  const [configLoadError, setConfigLoadError] = useState<string | null>(null);
  const [openRow, setOpenRow] = useState<'pref' | 'conn' | 'kill' | 'dns' | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [staleAgentMark, setStaleAgentMark] = useState(false);

  // Offline observation vs explicit external probe
  const [egressObserve, setEgressObserve] = useState<ProcessEgressObserveReport | null>(null);
  const [killSwitchReport, setKillSwitchReport] = useState<KillSwitchVerifyReport | null>(null);
  const [dnsReport, setDnsReport] = useState<DnsPathVerifyReport | null>(null);
  const [ipResult, setIpResult] = useState<EgressIpTestResult | null>(null);
  const [diagBusy, setDiagBusy] = useState<'observe' | 'kill' | 'dns' | 'ip' | null>(null);
  const [externalConfirmed, setExternalConfirmed] = useState(false);

  const [fallbackProxyUrl, setFallbackProxyUrl] = useState('');
  const [savingFallback, setSavingFallback] = useState(false);

  // Per-account Mihomo / subscriptions
  const [engineStatus, setEngineStatus] = useState<EngineInstallStatus | null>(null);
  const [installingEngine, setInstallingEngine] = useState(false);
  const [catalog, setCatalog] = useState<ProxyCatalog>({ sources: [] });
  const [subUrl, setSubUrl] = useState('');
  const [subName, setSubName] = useState('');
  const [catalogBusy, setCatalogBusy] = useState<string | null>(null);
  const [clashCandidates, setClashCandidates] = useState<LocalClashProfileCandidate[]>([]);
  const [scanningClash, setScanningClash] = useState(false);
  const [clashScanned, setClashScanned] = useState(false);

  const codexAccounts = useCodexAccountStore((s) => s.accounts);
  const codexAccountsLoaded = useCodexAccountStore((s) => s.accountsLoaded);
  const fetchCodexAccounts = useCodexAccountStore((s) => s.fetchAccounts);
  const updateCodexEgress = useCodexAccountStore((s) => s.updateAccountEgressProxy);
  const vaultAll = useVaultAccounts('all');

  const [otherBindings, setOtherBindings] = useState<Record<string, AntigravityProxyView>>({});
  const [bindingBusyKey, setBindingBusyKey] = useState<string | null>(null);
  const [accountIpMap, setAccountIpMap] = useState<Record<string, string>>({});


  const effectiveSelectedAgent: PlatformId | 'all' =
    selectedAgent === 'antigravity_ide' ? 'antigravity' : selectedAgent;
  const scopeLabel =
    effectiveSelectedAgent === 'all' ? '全部软件' : getPlatformLabel(effectiveSelectedAgent, t);

  const uniqueRunningNames = useMemo(
    () => Array.from(new Set(runningClients.map((c) => c.client))),
    [runningClients],
  );

  useEffect(() => {
    if (demoObserveReport) {
      setEgressObserve(demoObserveReport);
      setStaleAgentMark(false);
    }
  }, [demoObserveReport]);

  const backendLive = demoBackendConnected || (tauriLive && Boolean(hostEnv?.backendConnected));

  useEffect(() => {
    if (egressObserve && !demoObserveReport) setStaleAgentMark(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveSelectedAgent]);

  const loadHostAndConfig = useCallback(async () => {
    try {
      setConfigLoadError(null);
      const [env, globalProxy] = await Promise.all([
        inspectHostProxyEnv(),
        getGlobalProxyConfig().catch(() => ({ enabled: false, url: '', no_proxy: 'localhost,127.0.0.1' })),
      ]);
      setHostEnv(env);
      setFallbackProxyUrl(globalProxy.url || '');
    } catch (err) {
      setConfigLoadError(`读取本机网络信息失败：${displayError(err)}`);
    }
  }, []);

  const loadCatalogAndEngine = useCallback(async () => {
    if (!tauriLive) return;
    try {
      const [cat, eng] = await Promise.all([
        getProxyCatalog().catch(() => ({ sources: [] })),
        getCodexProxyEngineStatus().catch(() => null),
      ]);
      setCatalog(cat);
      setEngineStatus(eng);
    } catch {}
  }, [tauriLive]);

  const loadOtherPlatformBindings = useCallback(async () => {
    if (!tauriLive) return;
    const platforms = PROXY_ACCOUNT_PLATFORMS.filter((p) => p !== 'codex');
    const next: Record<string, AntigravityProxyView> = {};
    await Promise.all(
      platforms.map(async (platform) => {
        try {
          const views =
            platform === 'antigravity'
              ? await antigravityProxyApi.list()
              : isProviderProxyPlatform(platform)
                ? await providerAccountProxyApi(platform).list()
                : [];
          views.forEach((v) => {
            next[`${platform}:${v.accountId}`] = v;
          });
        } catch {}
      }),
    );
    setOtherBindings(next);
  }, [tauriLive]);

  useEffect(() => {
    void loadHostAndConfig();
    void loadCatalogAndEngine();
    void loadOtherPlatformBindings();
  }, [loadCatalogAndEngine, loadHostAndConfig, loadOtherPlatformBindings]);

  useEffect(() => {
    if (!codexAccountsLoaded && tauriLive) {
      void fetchCodexAccounts().catch(() => {});
    }
  }, [codexAccountsLoaded, fetchCodexAccounts, tauriLive]);


  useEffect(() => {
    if (!tauriLive || !engineInstallActive(engineStatus)) return;
    const timer = window.setInterval(() => {
      void getCodexProxyEngineStatus()
        .then((next) => {
          setEngineStatus(next);
          if (!engineInstallActive(next)) setInstallingEngine(false);
        })
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer);
  }, [engineStatus, tauriLive]);

  const switchMode = (next: EgressMode) => {
    setMode(next);
    saveMode(next);
  };

  const handleObserveOffline = async () => {
    if (!backendLive) {
      onNotice('请在桌面应用中查看本机网络。', true);
      return;
    }
    if (!tauriLive && demoObserveReport) {
      setEgressObserve(demoObserveReport);
      setStaleAgentMark(false);
      onObserveUpdated?.(demoObserveReport);
      onNotice('已刷新示例，未读取本机网络。');
      return;
    }
    setDiagBusy('observe');
    try {
      const [obs] = await Promise.all([observeClientConnections(), loadHostAndConfig()]);
      setEgressObserve(obs);
      setStaleAgentMark(false);
      onObserveUpdated?.(obs);
      onNotice(obs.summary, obs.telemetryDomainHits.length > 0);
    } catch (err) {
      // 表读取失败时不能保留上一轮线索，更不能用空结果表示没有连接。
      setEgressObserve(null);
      onObserveUpdated?.(null);
      onNotice(`查看失败：${displayError(err)}`, true);
    } finally {
      setDiagBusy(null);
    }
  };

  const handleRunKillSwitch = async () => {
    if (!tauriLive) return;
    setDiagBusy('kill');
    try {
      const res = await verifyKillSwitch();
      setKillSwitchReport(res);
      onNotice(res.summary, !res.ok);
    } catch (err) {
      onNotice(`检查失败：${displayError(err)}`, true);
    } finally {
      setDiagBusy(null);
    }
  };

  const handleRunDnsCheck = async () => {
    if (!tauriLive) return;
    setDiagBusy('dns');
    try {
      const res = await verifyDnsPath();
      setDnsReport(res);
      onNotice(res.summary, res.verdict === 'dns_unreachable');
    } catch (err) {
      onNotice(`检查失败：${displayError(err)}`, true);
    } finally {
      setDiagBusy(null);
    }
  };

  const handleTestCurrentIp = async () => {
    if (!externalConfirmed) {
      onNotice('请先在「网络体检与本机诊断」中勾选允许向外发测试请求。', true);
      return;
    }
    if (!tauriLive) return;
    setDiagBusy('ip');
    try {
      const res = await testEgressIp(Boolean(fallbackProxyUrl.trim()), fallbackProxyUrl.trim() || undefined);
      setIpResult(res);
      if (res.ok && res.ip) {
        onNotice(`本次测试的出口 IP 为 ${res.ip}（${res.latencyMs} 毫秒）`);
      } else {
        onNotice(res.error || '出口测试失败', true);
      }
    } catch (err) {
      onNotice(`测试失败：${displayError(err)}`, true);
    } finally {
      setDiagBusy(null);
    }
  };

  const handleSyncSystemProxy = async () => {
    const server = hostEnv?.systemProxyServer?.trim();
    if (!server) return;
    const normalized = normalizeProxyUrl(server);
    setSavingFallback(true);
    try {
      await saveGlobalProxyConfig({
        enabled: true,
        url: normalized,
        no_proxy: 'localhost,127.0.0.1',
      });
      setFallbackProxyUrl(normalized);
      onNotice(`命令行工具可使用系统代理 ${normalized} 作为备用。`);
    } catch (err) {
      onNotice(`保存失败：${displayError(err)}`, true);
    } finally {
      setSavingFallback(false);
    }
  };

  const handleSaveFallbackProxy = async () => {
    setSavingFallback(true);
    try {
      const normalized = fallbackProxyUrl.trim() ? normalizeProxyUrl(fallbackProxyUrl) : '';
      await saveGlobalProxyConfig({
        enabled: Boolean(normalized),
        url: normalized,
        no_proxy: 'localhost,127.0.0.1',
      });
      setFallbackProxyUrl(normalized);
      onNotice(normalized ? '已保存备用代理。' : '已关闭备用代理。');
    } catch (err) {
      onNotice(`保存失败：${displayError(err)}`, true);
    } finally {
      setSavingFallback(false);
    }
  };

  const handleInstallEngine = async () => {
    if (!tauriLive) return;
    setInstallingEngine(true);
    try {
      const status = await installCodexProxyEngine(`eng-${Date.now()}`);
      setEngineStatus(status);
      if (!engineInstallActive(status)) setInstallingEngine(false);
    } catch (err) {
      setInstallingEngine(false);
      onNotice(`安装失败：${displayError(err)}`, true);
    }
  };

  const handleImportSubscription = async () => {
    if (!subUrl.trim() || !tauriLive) return;
    setCatalogBusy('import');
    try {
      const next = await importProxyCatalog(
        `sub-${Date.now()}`,
        subName.trim() || '订阅线路',
        subUrl.trim(),
        'subscription',
      );
      setCatalog(next);
      setSubUrl('');
      setSubName('');
      onNotice('已导入订阅。现在可以为账号选择线路。');
    } catch (err) {
      onNotice(`导入失败：${t(catalogErrorKey(err))}`, true);
    } finally {
      setCatalogBusy(null);
    }
  };

  const handleScanLocalClash = async () => {
    if (!tauriLive) return;
    setScanningClash(true);
    try {
      setClashCandidates(await discoverLocalClashProfiles());
      setClashScanned(true);
    } catch (err) {
      onNotice(`扫描失败：${displayError(err)}`, true);
    } finally {
      setScanningClash(false);
    }
  };

  const handleImportLocalClash = async (cand: LocalClashProfileCandidate) => {
    setCatalogBusy(cand.path);
    try {
      const content = await readLocalClashProfile(cand.path);
      const next = await importProxyCatalog(
        `clash-${Date.now()}`,
        `${cand.client} · ${cand.name}`,
        content,
        'manual',
      );
      setCatalog(next);
      onNotice(`已读取「${cand.name}」，没有改动 Clash。`);
    } catch (err) {
      onNotice(`导入失败：${displayError(err)}`, true);
    } finally {
      setCatalogBusy(null);
    }
  };

  const handleRefreshSource = async (sourceId: string) => {
    setCatalogBusy(`refresh:${sourceId}`);
    try {
      setCatalog(await refreshProxyCatalog(`ref-${Date.now()}`, sourceId));
      onNotice('已更新节点列表。');
    } catch (err) {
      onNotice(`刷新失败：${t(catalogErrorKey(err))}`, true);
    } finally {
      setCatalogBusy(null);
    }
  };

  const handleRemoveSource = async (sourceId: string, name: string) => {
    setCatalogBusy(`rm:${sourceId}`);
    try {
      setCatalog(await removeProxyCatalog(sourceId));
      onNotice(`已移除节点来源「${name}」。`);
    } catch (err) {
      onNotice(`移除失败：${t(catalogErrorKey(err))}`, true);
    } finally {
      setCatalogBusy(null);
    }
  };

  const accountRows = useMemo<UnifiedAccountRow[]>(() => {
    if (demoAccounts && !tauriLive) {
      return demoAccounts.map((a) => ({
        platformId: a.platformId,
        accountId: a.accountId,
        label: a.label,
        sourceId: '',
        itemId: '',
        currentNodeLabel: a.egressLabel,
      }));
    }
    const rows: UnifiedAccountRow[] = [];
    const seen = new Set<string>();
    codexAccounts.forEach((acc) => {
      const key = `codex:${acc.id}`;
      seen.add(key);
      const b = acc.egress_proxy;
      rows.push({
        platformId: 'codex',
        accountId: acc.id,
        label: acc.email || acc.id,
        sourceId: b?.sourceId ?? '',
        itemId: b?.itemId ?? '',
        currentNodeLabel: b?.name || b?.selectedName || (b ? '已选线路' : '跟随电脑网络'),
      });
    });
    vaultAll.items.forEach((item) => {
      const normalizedPlatform =
        item.platformId === 'antigravity_ide' ? 'antigravity' : item.platformId;
      if (!PROXY_ACCOUNT_PLATFORMS.includes(normalizedPlatform as ProxyAccountPlatform)) return;
      const dedupeKey = `${normalizedPlatform}:${item.id}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      const view = otherBindings[`${item.platformId}:${item.id}`] ?? otherBindings[dedupeKey];
      const binding = view?.binding;
      rows.push({
        platformId: normalizedPlatform as ProxyAccountPlatform,
        accountId: item.id,
        label: item.label,
        sourceId: binding?.sourceId ?? '',
        itemId: binding?.itemId ?? '',
        currentNodeLabel: binding?.name || binding?.selectedName || (binding ? '已选线路' : '跟随电脑网络'),
      });
    });
    return rows;
  }, [codexAccounts, demoAccounts, otherBindings, tauriLive, vaultAll.items]);

  const visibleRows = useMemo(() => {
    if (effectiveSelectedAgent === 'all') return accountRows;
    return accountRows.filter((row) => row.platformId === effectiveSelectedAgent);
  }, [accountRows, effectiveSelectedAgent]);

  const scopedConnections = useMemo(() => {
    if (!egressObserve) return [];
    if (effectiveSelectedAgent === 'all') return egressObserve.connections;
    const matchNeedle =
      effectiveSelectedAgent === 'codex'
        ? 'codex'
        : effectiveSelectedAgent === 'claude_manager'
          ? 'claude'
          : effectiveSelectedAgent.toLowerCase();
    return egressObserve.connections.filter(
      (c) =>
        c.client.toLowerCase().includes(matchNeedle) ||
        c.processName.toLowerCase().includes(matchNeedle),
    );
  }, [effectiveSelectedAgent, egressObserve]);

  const handleBindAccount = async (row: UnifiedAccountRow, value: string) => {
    if (!tauriLive) {
      onNotice('请在桌面应用中绑定线路。');
      return;
    }
    const busyId = `${row.platformId}:${row.accountId}`;
    setBindingBusyKey(busyId);
    try {
      if (!value) {
        if (row.platformId === 'codex') {
          await updateCodexEgress(row.accountId, null, false);
        } else if (row.platformId === 'antigravity') {
          await antigravityProxyApi.clear(row.accountId);
          await loadOtherPlatformBindings();
        } else if (isProviderProxyPlatform(row.platformId)) {
          await providerAccountProxyApi(row.platformId).clear(row.accountId);
          await loadOtherPlatformBindings();
        }
        onNotice(`「${maskAccountLabel(row.label)}」已切回跟随电脑网络。`);
        return;
      }
      const [sourceId, itemId] = value.split('::');
      const source = catalog.sources.find((s) => s.id === sourceId);
      if (!source || !itemId) return;
      const selections = defaultProxySelections(source, itemId, {}) ?? {};
      if (row.platformId === 'codex') {
        await bindProxyCatalog(row.accountId, sourceId, itemId, selections);
        await fetchCodexAccounts();
      } else if (row.platformId === 'antigravity') {
        await antigravityProxyApi.bind(row.accountId, sourceId, itemId, selections);
        await loadOtherPlatformBindings();
      } else if (isProviderProxyPlatform(row.platformId)) {
        await providerAccountProxyApi(row.platformId).bind(row.accountId, sourceId, itemId, selections);
        await loadOtherPlatformBindings();
      }
      onNotice(`已为「${maskAccountLabel(row.label)}」选好线路，重启软件后生效。`);
    } catch (err) {
      onNotice(`设置失败：${t(catalogErrorKey(err))}`, true);
    } finally {
      setBindingBusyKey(null);
    }
  };

  const handleTestCodexAccount = async (row: UnifiedAccountRow) => {
    if (!externalConfirmed) {
      onNotice('请先在「网络体检与本机诊断」中勾选允许向外发测试请求。', true);
      return;
    }
    const busyId = `probe:${row.accountId}`;
    setBindingBusyKey(busyId);
    try {
      const res = await testCodexAccountProxy(row.accountId, `probe-${Date.now()}`, null);
      setAccountIpMap((prev) => ({ ...prev, [row.accountId]: `${res.ip} (${res.latencyMs}ms)` }));
      onNotice(`「${maskAccountLabel(row.label)}」这次测试看到的出口：${res.ip}（${res.latencyMs}ms）`);
    } catch (err) {
      onNotice(`测试失败：${t(catalogErrorKey(err))}`, true);
    } finally {
      setBindingBusyKey(null);
    }
  };

  const supportedNodeCount = (src: ProxyCatalogSource) =>
    src.nodes.filter((n) => n.supported).length;
  const engineReady = Boolean(engineStatus?.installedVersion);
  const engineDownloading = engineInstallActive(engineStatus) || installingEngine;
  const tunActive = Boolean(hostEnv?.tunActive);

  const heroHeadline = !backendLive
    ? '还没连上桌面端，暂时看不到本机网络'
    : !egressObserve
      ? '查看本机连接和账号线路'
      : staleAgentMark
        ? '已切换软件，请重新检查网络'
        : scopedConnections.length === 0
          ? `刚才没看到 ${scopeLabel} 在连网`
          : `刚查到 ${scopedConnections.length} 条 ${scopeLabel} 的连网记录`;

  const heroDesc = !backendLive
    ? '请在桌面应用中查看账号和网络。'
    : !egressObserve
      ? '只看本机连接，不向外发请求。'
      : '这里只显示本机连接，无法确认网站看到的 IP。';

  return (
    <div className="ps-stack">
      {/* Layer 1: Calm ELI5 Hero */}
      <section className="dt-group ps-hero">
        <div className="ps-hero-copy">
          <h2 className="ps-hero-title">{heroHeadline}</h2>
          <p className="ps-hero-desc">{heroDesc}</p>
        </div>
        <button
          type="button"
          className="dt-btn-primary"
          disabled={!backendLive || diagBusy !== null}
          onClick={() => void handleObserveOffline()}
        >
          <RefreshCw size={13} className={diagBusy === 'observe' ? 'spin' : undefined} />
          <span>{diagBusy === 'observe' ? '查询中…' : '查看连接'}</span>
        </button>
      </section>

      {uniqueRunningNames.length > 0 && backendLive && (
        <div className="ps-inline-feedback is-warning" role="status">
          <AlertTriangle size={14} />
          <span>
            检测到 <strong>{uniqueRunningNames.join('、')}</strong> 正在运行：改完线路后，重启对应软件才会生效。
          </span>
        </div>
      )}

      {/* Layer 2: Pure Per-Account Egress Table */}
      <section className="dt-group" aria-label="每个账号的独立线路">
        <div className="ps-card-head ps-pad-head">
          <div className="ps-card-head-left">
            <span className="ps-card-title">每个账号的独立线路</span>
            <span className="dt-tag">
              {effectiveSelectedAgent === 'all'
                ? `全部账号 · ${visibleRows.length}`
                : `仅看 ${scopeLabel} · ${visibleRows.length}`}
            </span>
          </div>
          <span className="ps-card-meta">单独选线路前，请先导入 Clash。</span>
        </div>

        <div className="ps-overview-list">
          {visibleRows.length > 0 ? (
            visibleRows.map((row) => {
              const rowKey = `${row.platformId}:${row.accountId}`;
              const selectedVal = row.sourceId && row.itemId ? `${row.sourceId}::${row.itemId}` : '';
              const busy =
                bindingBusyKey === rowKey ||
                bindingBusyKey === `probe:${row.accountId}`;
              const tested = accountIpMap[row.accountId];

              return (
                <div className="ps-file-row" key={rowKey} style={{ padding: '12px 16px', flexWrap: 'wrap', gap: 10, borderTop: '1px solid var(--dt-border)' }}>
                  <div className="dt-row-info" style={{ minWidth: 200 }}>
                    <span className="dt-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      {renderPlatformIcon(row.platformId, 14)}
                      <span>{maskAccountLabel(row.label)}</span>
                      {effectiveSelectedAgent === 'all' && (
                        <span className="dt-tag">{getPlatformLabel(row.platformId, t)}</span>
                      )}
                      {tested && <span className="dt-tag">{tested}</span>}
                    </span>
                    <span className="dt-row-desc">
                      当前线路：{row.currentNodeLabel}
                    </span>
                  </div>

                  <div className="ps-btn-row" style={{ flexWrap: 'wrap' }}>
                    <select
                      className="dt-select"
                      aria-label={`给 ${maskAccountLabel(row.label)} 选线路`}
                      disabled={busy || !backendLive}
                      value={selectedVal}
                      onChange={(event) => {
                        const value = event.target.value;
                        // 导入只打开配置面板，用户选中节点后才改账号线路。
                        if (value !== '__import__') return void handleBindAccount(row, value);
                        setImportOpen(true);
                        window.requestAnimationFrame(() => {
                          const panel = document.getElementById('ps-network-tools');
                          panel?.scrollIntoView({ block: 'nearest' });
                          panel?.querySelector('summary')?.focus();
                        });
                      }}
                    >
                      <option value="">跟随电脑网络</option>
                      <option value="__import__">单独配置线路 · 导入 Clash</option>
                      {catalog.sources.map((src) => {
                        const nodes = src.nodes.filter((n) => n.supported);
                        if (nodes.length === 0) return null;
                        return (
                          <optgroup key={src.id} label={src.name}>
                            {nodes.map((node) => (
                              <option key={node.id} value={`${src.id}::${node.id}`}>
                                {node.name}
                              </option>
                            ))}
                          </optgroup>
                        );
                      })}
                    </select>

                    {row.platformId === 'codex' && selectedVal && (
                      <button
                        type="button"
                        className="dt-btn"
                        disabled={busy || !backendLive}
                        onClick={() => void handleTestCodexAccount(row)}
                      >
                        测出口
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          ) : (
            <div className="ps-empty-state">
              <div className="ps-muted-text">
                {!backendLive
                  ? '请打开桌面应用，为每个账号选择独立线路。'
                  : effectiveSelectedAgent !== 'all'
                    ? `「${scopeLabel}」还没导入账号。`
                    : '还没导入 AI 账号。'}
              </div>
            </div>
          )}
        </div>

      </section>

      <section className="dt-group">
        <div className="dt-row" style={{ flexWrap: 'wrap' }}>
          <div className="dt-row-info">
            <label htmlFor="ps-fallback" className="dt-row-label">备用代理</label>
            <span className="dt-row-desc">供使用全局代理的请求使用。留空保存即可关闭。</span>
          </div>
          <div className="ps-inline-inputs">
            <input id="ps-fallback" className="dt-input dt-input-mono" value={fallbackProxyUrl}
              placeholder="http://127.0.0.1:7897" disabled={!tauriLive || savingFallback}
              onChange={(event) => setFallbackProxyUrl(event.target.value)} />
            <button type="button" className="dt-btn" disabled={!tauriLive || savingFallback}
              onClick={() => void handleSaveFallbackProxy()}>保存</button>
          </div>
        </div>
      </section>
      <details className="dt-group">
        <summary className="ps-pad-head" style={{ cursor: 'pointer', fontSize: 13 }}>
          <strong>网络体检与本机诊断</strong>　<span className="ps-card-meta">默认只检查本机</span>
        </summary>

        <div className="ps-overview-list">
          {/* Preference */}
          <div className="ps-overview-group">
            <button
              type="button"
              className="ps-overview-row"
              aria-expanded={openRow === 'pref'}
              onClick={() => setOpenRow(openRow === 'pref' ? null : 'pref')}
            >
              <span className="ps-overview-icon"><Globe size={16} /></span>
              <div className="ps-overview-copy">
                <div className="ps-overview-title">上网方式偏好</div>
                <div className="ps-overview-evidence">
                  {mode === 'follow_host' ? '跟随电脑设置。请结合下方连接记录核对。' : '已按账号分开选线路。'}
                </div>
              </div>
              <span className={`ps-badge ${configLoadError ? 'is-warning' : backendLive ? 'is-info' : 'is-muted'}`}>
                {configLoadError ? '未知' : backendLive ? '已设置' : '未知'}
              </span>
              <span className="ps-overview-action">
                {openRow === 'pref' ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
            </button>
            {openRow === 'pref' && (
              <div className="ps-overview-detail">
                <div className="ps-egress-mode-grid" role="radiogroup" aria-label="上网方式偏好">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mode === 'follow_host'}
                    className={`dt-group ps-egress-mode-card${mode === 'follow_host' ? ' is-active' : ''}`}
                    onClick={() => switchMode('follow_host')}
                  >
                    <strong>跟随电脑网络</strong>
                    <span className="ps-card-meta">默认跟随电脑的网络设置</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mode === 'per_account'}
                    className={`dt-group ps-egress-mode-card${mode === 'per_account' ? ' is-active' : ''}`}
                    onClick={() => switchMode('per_account')}
                  >
                    <strong>每个账号单独选线路</strong>
                    <span className="ps-card-meta">给不同账号配不同线路</span>
                  </button>
                </div>
                {backendLive && hostEnv?.systemProxyEnabled && hostEnv.systemProxyServer && !tunActive && (
                  <div className="ps-card-head">
                    <span className="ps-card-meta">
                      发现系统代理 <code>{hostEnv.systemProxyServer}</code>（命令行工具可能不自动用它）。
                    </span>
                    <button type="button" className="dt-btn" disabled={savingFallback} onClick={() => void handleSyncSystemProxy()}>
                      同步给命令行
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Connections */}
          <div className="ps-overview-group">
            <button
              type="button"
              className="ps-overview-row"
              aria-expanded={openRow === 'conn'}
              onClick={() => setOpenRow(openRow === 'conn' ? null : 'conn')}
            >
              <span className="ps-overview-icon"><Activity size={16} /></span>
              <div className="ps-overview-copy">
                <div className="ps-overview-title">软件正在连哪儿</div>
                <div className="ps-overview-evidence">
                  {!backendLive
                    ? '未连桌面端，读不到连接记录。'
                    : !egressObserve
                      ? '还没查过。'
                      : staleAgentMark
                        ? '切换软件后旧结果已过期。'
                        : scopedConnections.length === 0
                          ? `刚才没看到 ${scopeLabel} 有活动连接。`
                          : `找到 ${scopedConnections.length} 条本机连接，无法确认公网 IP。`}
                </div>
              </div>
              <span className={`ps-badge ${!backendLive || !egressObserve || scopedConnections.length === 0 ? 'is-muted' : staleAgentMark ? 'is-warning' : 'is-info'}`}>
                {!backendLive ? '未知' : !egressObserve ? '未查' : staleAgentMark ? '已过期' : `${scopedConnections.length} 条线索`}
              </span>
              <span className="ps-overview-action">
                {openRow === 'conn' ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
            </button>
            {openRow === 'conn' && (
              <div className="ps-overview-detail">
                {scopedConnections.length > 0 ? (
                  <div className="ps-file-list">
                    {scopedConnections.slice(0, 20).map((conn, idx) => (
                      <div key={`${conn.pid}-${conn.remoteAddr}-${conn.remotePort}-${idx}`} className="ps-file-row">
                        <span>
                          <span className="dt-tag" style={{ marginRight: 6 }}>{conn.client}</span>
                          <code className="dt-row-mono">PID {conn.pid} → {conn.remoteAddr}:{conn.remotePort}</code>
                        </span>
                        <span className="ps-badge is-muted">
                          {conn.classification === 'via_local_proxy' ? '匹配代理端口，出口未确认' : conn.classification === 'local_ipc' ? '本机连接' : '远端线索'}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="ps-card-meta">暂时没有活动连接线索。</div>
                )}
              </div>
            )}
          </div>

          {/* Kill switch */}
          <div className="ps-overview-group">
            <button
              type="button"
              className="ps-overview-row"
              aria-expanded={openRow === 'kill'}
              onClick={() => setOpenRow(openRow === 'kill' ? null : 'kill')}
            >
              <span className="ps-overview-icon"><ShieldAlert size={16} /></span>
              <div className="ps-overview-copy">
                <div className="ps-overview-title">代理断了会不会直连</div>
                <div className="ps-overview-evidence">
                  {killSwitchReport ? killSwitchReport.summary : '只测试松松的网络，AI 软件可能用其他线路。'}
                </div>
              </div>
              <span className={`ps-badge ${!killSwitchReport ? 'is-muted' : killSwitchReport.verdict === 'verified_fail_closed' ? 'is-info' : 'is-warning'}`}>
                {!killSwitchReport ? '未测' : killSwitchReport.verdict === 'verified_fail_closed' ? '本机已阻断' : '有提醒'}
              </span>
              <span className="ps-overview-action">
                {openRow === 'kill' ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
            </button>
            {openRow === 'kill' && (
              <div className="ps-overview-detail">
                <button type="button" className="dt-btn" disabled={!tauriLive || diagBusy !== null} onClick={() => void handleRunKillSwitch()}>
                  {diagBusy === 'kill' ? '测试中…' : '运行本机阻断自检（不连外网）'}
                </button>
              </div>
            )}
          </div>

          {/* DNS */}
          <div className="ps-overview-group">
            <button
              type="button"
              className="ps-overview-row"
              aria-expanded={openRow === 'dns'}
              onClick={() => setOpenRow(openRow === 'dns' ? null : 'dns')}
            >
              <span className="ps-overview-icon"><ExternalLink size={16} /></span>
              <div className="ps-overview-copy">
                <div className="ps-overview-title">网址解析检查（DNS）</div>
                <div className="ps-overview-evidence">
                  {dnsReport ? dnsReport.detail : '还没检查过本机网址解析环境。'}
                </div>
              </div>
              <span className={`ps-badge ${!dnsReport ? 'is-muted' : dnsReport.verdict === 'dns_unreachable' ? 'is-risk' : 'is-info'}`}>
                {!dnsReport ? '未测' : dnsReport.systemDnsResult === 'fake_ip' ? 'Fake-IP' : dnsReport.dohReachable ? 'DoH 可达' : '仅本机'}
              </span>
              <span className="ps-overview-action">
                {openRow === 'dns' ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
            </button>
            {openRow === 'dns' && (
              <div className="ps-overview-detail">
                <span className="ps-card-meta">检查 DoH 需要先勾选下方「允许向外发测试请求」。</span>
              </div>
            )}
          </div>
        </div>

        <div className="ps-overview-detail">
          <label className="ps-preview-check" style={{ cursor: 'pointer' }}>
            <input
              type="checkbox"
              className="dt-checkbox"
              checked={externalConfirmed}
              onChange={(e) => setExternalConfirmed(e.target.checked)}
            />
            <span className="ps-card-meta">
              允许松松向 <code>api.ipify.org</code>、<code>223.5.5.5</code> 和 <code>1.1.1.1</code> 发测试请求。结果只代表松松。
            </span>
          </label>
          <div className="ps-btn-row">
            <button type="button" className="dt-btn" disabled={!tauriLive || !externalConfirmed || diagBusy !== null} onClick={() => void handleTestCurrentIp()}>
              {diagBusy === 'ip' ? '探测中…' : '测松松出口 IP'}
            </button>
            <button type="button" className="dt-btn" disabled={!tauriLive || !externalConfirmed || diagBusy !== null} onClick={() => void handleRunDnsCheck()}>
              {diagBusy === 'dns' ? '探测中…' : '测加密 DNS 可达性'}
            </button>
            {ipResult?.ok && ipResult.ip && (
              <span className="dt-tag">出口 IP：{ipResult.ip}（{ipResult.latencyMs}ms）</span>
            )}
          </div>
        </div>
      </details>
      <details className="dt-group" id="ps-network-tools" open={importOpen}
        onToggle={(event) => setImportOpen(event.currentTarget.open)}>
        <summary className="ps-pad-head" style={{ cursor: 'pointer', fontSize: 13 }}>
          <strong>Clash 线路</strong>　<span className="ps-card-meta">读取本机配置或添加订阅</span>
        </summary>
          <div className="ps-overview-detail">
            {backendLive && !engineReady && (
              <div className="ps-detail-card">
                <div className="ps-card-head">
                  <strong>安装分流工具 Mihomo</strong>
                  <button
                    type="button"
                    className="dt-btn-primary"
                    disabled={engineDownloading}
                    onClick={() => void handleInstallEngine()}
                  >
                    {engineDownloading && <Loader2 size={13} className="spin" />}
                    <span>{engineDownloading ? '安装中…' : '一键安装'}</span>
                  </button>
                </div>
                <span className="ps-card-meta">为不同账号分配线路时才需要。不会改动 Clash。</span>
              </div>
            )}

            <div className="ps-detail-card">
              <div className="ps-card-head">
                <strong>导入线路</strong>
                <button
                  type="button"
                  className="dt-btn"
                  disabled={!backendLive || scanningClash || catalogBusy !== null}
                  onClick={() => void handleScanLocalClash()}
                >
                  <FolderSearch size={13} />
                  <span>{scanningClash ? '查找中…' : '从本机 Clash 读取'}</span>
                </button>
              </div>
              <div className="ps-sub-import-row">
                <input
                  type="text"
                  className="dt-input"
                  style={{ width: 140 }}
                  value={subName}
                  onChange={(e) => setSubName(e.target.value)}
                  placeholder="起个名字（可选）"
                />
                <input
                  type="text"
                  className="dt-input dt-input-mono ps-sub-url-input"
                  value={subUrl}
                  onChange={(e) => setSubUrl(e.target.value)}
                  placeholder="粘贴 Clash / Mihomo 订阅链接"
                />
                <button
                  type="button"
                  className="dt-btn-primary"
                  disabled={!backendLive || catalogBusy !== null || !subUrl.trim()}
                  onClick={() => void handleImportSubscription()}
                >
                  <Plus size={13} />
                  <span>导入订阅</span>
                </button>
              </div>
              {clashScanned && (
                <div className="ps-clash-candidate-list">
                  {clashCandidates.length > 0 ? (
                    clashCandidates.map((cand) => (
                      <div key={cand.path} className="ps-clash-candidate-row">
                        <span className="dt-tag">{cand.client}</span>
                        <span className="ps-allowlist-label">{cand.name}</span>
                        <button
                          type="button"
                          className="dt-btn"
                          disabled={catalogBusy !== null}
                          onClick={() => void handleImportLocalClash(cand)}
                        >
                          导入
                        </button>
                      </div>
                    ))
                  ) : (
                    <div className="ps-card-meta">没在默认文件夹找到本机 Clash 配置。</div>
                  )}
                </div>
              )}
              {catalog.sources.length > 0 && (
                <div className="ps-source-list">
                  {catalog.sources.map((src) => (
                    <div key={src.id} className="ps-source-row">
                      <div className="ps-card-head-left">
                        <strong>{src.name}</strong>
                        <span className="dt-tag">{supportedNodeCount(src)} 条可用线路</span>
                      </div>
                      <div className="ps-btn-row">
                        {src.kind === 'subscription' && (
                          <button type="button" className="dt-btn" onClick={() => void handleRefreshSource(src.id)}>
                            更新
                          </button>
                        )}
                        <button type="button" className="dt-btn-ghost" onClick={() => void handleRemoveSource(src.id, src.name)}>
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
      </details>
    </div>
  );
}
