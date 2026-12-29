import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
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
import {
  discoverLocalClashProfiles,
  exportTelemetryBlocklist,
  getGlobalProxyConfig,
  getTunBypassConfig,
  inspectHostProxyEnv,
  isTauriRuntime,
  observeClientConnections,
  readLocalClashProfile,
  saveGlobalProxyConfig,
  saveTunBypassConfig,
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
  type TunBypassConfig,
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
import { useCodexAccountStore } from '../../stores/useCodexAccountStore';
import { useVaultAccounts } from '../../services/songsongVaultService';
import {
  isProviderProxyPlatform,
  PROXY_ACCOUNT_PLATFORMS,
  type ProxyAccountPlatform,
} from '../../utils/proxyManagementNavigation';

type EgressMode = 'follow_host' | 'per_account';
type AdvancedSection = 'accounts' | 'nic_vpn' | 'external_probe' | null;
const EGRESS_MODE_STORAGE_KEY = 'songsong.egress_mode.v1';

interface NetworkEgressTabProps {
  selectedAgent: PlatformId | 'all';
  runningClients?: RunningClientWarning[];
  onObserveUpdated?: (obs: ProcessEgressObserveReport | null) => void;
  onNotice: (text: string, error?: boolean) => void;
}

interface UnifiedAccountRow {
  platformId: ProxyAccountPlatform;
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
  onObserveUpdated,
  onNotice,
}: NetworkEgressTabProps) {
  const { t } = useTranslation();
  const tauriLive = isTauriRuntime();

  const [mode, setMode] = useState<EgressMode>(loadSavedMode);
  const [hostEnv, setHostEnv] = useState<HostProxyConflictReport | null>(null);
  const [tunBypass, setTunBypass] = useState<TunBypassConfig>({
    enabled: true,
    interfaceName: null,
    updatedAt: 0,
  });
  const [openRow, setOpenRow] = useState<'pref' | 'conn' | 'kill' | 'dns' | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState<AdvancedSection>(null);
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

  // Per-account Mihomo state (inside Advanced)
  const [engineStatus, setEngineStatus] = useState<EngineInstallStatus | null>(null);
  const [installingEngine, setInstallingEngine] = useState(false);
  const [catalog, setCatalog] = useState<ProxyCatalog>({ sources: [] });
  const [subUrl, setSubUrl] = useState('');
  const [subName, setSubName] = useState('');
  const [catalogBusy, setCatalogBusy] = useState<string | null>(null);
  const [clashCandidates, setClashCandidates] = useState<LocalClashProfileCandidate[]>([]);
  const [scanningClash, setScanningClash] = useState(false);
  const [clashScanned, setClashScanned] = useState(false);
  const [copiedBypass, setCopiedBypass] = useState(false);

  const codexAccounts = useCodexAccountStore((s) => s.accounts);
  const codexAccountsLoaded = useCodexAccountStore((s) => s.accountsLoaded);
  const fetchCodexAccounts = useCodexAccountStore((s) => s.fetchAccounts);
  const updateCodexEgress = useCodexAccountStore((s) => s.updateAccountEgressProxy);
  const vaultAll = useVaultAccounts('all');

  const [otherBindings, setOtherBindings] = useState<Record<string, AntigravityProxyView>>({});
  const [bindingBusyKey, setBindingBusyKey] = useState<string | null>(null);
  const [accountIpMap, setAccountIpMap] = useState<Record<string, string>>({});

  const [blockFormat, setBlockFormat] = useState<'clash' | 'hosts' | 'domains'>('clash');
  const [blocklist, setBlocklist] = useState('');
  const [copiedList, setCopiedList] = useState(false);

  const effectiveSelectedAgent: PlatformId | 'all' =
    selectedAgent === 'antigravity_ide' ? 'antigravity' : selectedAgent;
  const scopeLabel =
    effectiveSelectedAgent === 'all' ? '已监控客户端' : getPlatformLabel(effectiveSelectedAgent, t);

  const uniqueRunningNames = useMemo(
    () => Array.from(new Set(runningClients.map((c) => c.client))),
    [runningClients],
  );

  // Mark previous observation stale whenever the selected agent changes
  useEffect(() => {
    if (egressObserve) setStaleAgentMark(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveSelectedAgent]);

  const loadHostAndConfig = useCallback(async () => {
    try {
      const [env, bypass, globalProxy] = await Promise.all([
        inspectHostProxyEnv(),
        getTunBypassConfig().catch(() => ({ enabled: true, interfaceName: null, updatedAt: 0 })),
        getGlobalProxyConfig().catch(() => ({ enabled: false, url: '', no_proxy: 'localhost,127.0.0.1' })),
      ]);
      setHostEnv(env);
      setTunBypass(bypass);
      setFallbackProxyUrl(globalProxy.url || '');
    } catch {}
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
    void exportTelemetryBlocklist(blockFormat).then(setBlocklist).catch(() => {});
  }, [blockFormat]);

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

  const backendLive = tauriLive && Boolean(hostEnv?.backendConnected);

  const switchMode = (next: EgressMode) => {
    setMode(next);
    saveMode(next);
  };

  // Pure offline observation: reads local TCP table only, ZERO external requests
  const handleObserveOffline = async () => {
    if (!backendLive) {
      onNotice('未连接桌面端，无法读取本机网络。', true);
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
      onNotice(`本机观测失败：${String(err)}`, true);
    } finally {
      setDiagBusy(null);
    }
  };

  const handleRunKillSwitch = async () => {
    if (!backendLive) return;
    setDiagBusy('kill');
    try {
      const res = await verifyKillSwitch();
      setKillSwitchReport(res);
      onNotice(res.summary, !res.ok);
    } catch (err) {
      onNotice(`探测失败：${String(err)}`, true);
    } finally {
      setDiagBusy(null);
    }
  };

  const handleRunDnsCheck = async () => {
    if (!backendLive) return;
    setDiagBusy('dns');
    try {
      const res = await verifyDnsPath();
      setDnsReport(res);
      onNotice(res.summary, res.verdict === 'dns_unreachable');
    } catch (err) {
      onNotice(`域名解析检查失败：${String(err)}`, true);
    } finally {
      setDiagBusy(null);
    }
  };

  const handleTestCurrentIp = async () => {
    if (!backendLive) return;
    setDiagBusy('ip');
    try {
      const useSysProxy = Boolean(!hostEnv?.tunActive && hostEnv?.systemProxyEnabled && hostEnv.systemProxyServer);
      const proxyAddr = useSysProxy ? normalizeProxyUrl(hostEnv!.systemProxyServer!) : undefined;
      const res = await testEgressIp(useSysProxy, proxyAddr);
      setIpResult(res);
      onNotice(
        res.ok
          ? `松松本次测试请求出口：${res.ip}（${res.latencyMs}ms；不代表客户端连接）`
          : res.error || '外部出口探测失败。',
        !res.ok,
      );
    } finally {
      setDiagBusy(null);
    }
  };

  const handleSyncSystemProxy = async () => {
    if (!hostEnv?.systemProxyServer || !backendLive) return;
    const normalized = normalizeProxyUrl(hostEnv.systemProxyServer);
    setSavingFallback(true);
    try {
      await saveGlobalProxyConfig({
        enabled: true,
        url: normalized,
        no_proxy: 'localhost,127.0.0.1',
      });
      setFallbackProxyUrl(normalized);
      onNotice(`已把系统代理 ${normalized} 写入 CLI 环境变量兜底（重启 CLI 后生效）。`);
    } catch (err) {
      onNotice(`同步失败：${String(err)}`, true);
    } finally {
      setSavingFallback(false);
    }
  };

  const handleSaveFallbackProxy = async () => {
    if (!backendLive) return;
    const trimmed = fallbackProxyUrl.trim();
    const normalized = trimmed ? normalizeProxyUrl(trimmed) : '';
    setSavingFallback(true);
    try {
      await saveGlobalProxyConfig({
        enabled: Boolean(normalized),
        url: normalized,
        no_proxy: 'localhost,127.0.0.1',
      });
      setFallbackProxyUrl(normalized);
      onNotice(
        normalized
          ? `已保存兜底代理 ${normalized}（重启 CLI 后生效）。`
          : '已清除兜底代理，切回跟随系统默认。',
      );
    } catch (err) {
      onNotice(`保存失败：${String(err)}`, true);
    } finally {
      setSavingFallback(false);
    }
  };

  const handleToggleTunBypass = async (nextEnabled: boolean, nextNic: string | null) => {
    const prev = tunBypass;
    setTunBypass({ enabled: nextEnabled, interfaceName: nextNic, updatedAt: Math.floor(Date.now() / 1000) });
    try {
      const saved = await saveTunBypassConfig(nextEnabled, nextNic);
      setTunBypass(saved);
      onNotice(
        saved.enabled
          ? `已开启手动绕过 TUN（${saved.interfaceName ? `绑定网卡：${saved.interfaceName}` : '自动选择物理网卡'}）。`
          : '已恢复默认跟随系统路由。',
      );
    } catch (err) {
      setTunBypass(prev);
      onNotice(`保存失败：${String(err)}`, true);
    }
  };

  const handleInstallEngine = async () => {
    if (!backendLive) return;
    setInstallingEngine(true);
    try {
      const status = await installCodexProxyEngine(null);
      setEngineStatus(status);
      onNotice('正在后台下载并校验轻量分流内核（Mihomo）。');
    } catch (err) {
      setInstallingEngine(false);
      onNotice(`安装内核失败：${String(err)}`, true);
    }
  };

  const handleImportSubscription = async () => {
    const url = subUrl.trim();
    if (!url || !backendLive) return;
    setCatalogBusy('import');
    try {
      const fallbackName = subName.trim() || '我的订阅';
      const next = await importProxyCatalog(`sub-${Date.now()}`, fallbackName, url, 'subscription', {
        protocol: 'auto',
        format: 'auto',
        skipInvalid: true,
        skipDuplicates: true,
        fallbackName,
      });
      setCatalog(next);
      setSubUrl('');
      setSubName('');
      onNotice('订阅导入成功！');
    } catch (err) {
      onNotice(`导入失败：${t(catalogErrorKey(err))}`, true);
    } finally {
      setCatalogBusy(null);
    }
  };

  const handleScanLocalClash = async () => {
    if (!backendLive) return;
    setScanningClash(true);
    setClashScanned(true);
    try {
      const list = await discoverLocalClashProfiles();
      setClashCandidates(list);
      if (list.length === 0) onNotice('未在默认目录找到本机 Clash 配置。');
    } catch (err) {
      onNotice(`扫描失败：${String(err)}`, true);
    } finally {
      setScanningClash(false);
    }
  };

  const handleImportLocalClash = async (candidate: LocalClashProfileCandidate) => {
    setCatalogBusy(`clash-${candidate.path}`);
    try {
      const content = await readLocalClashProfile(candidate.path);
      const next = await importProxyCatalog(
        `local-${Date.now()}`,
        candidate.name,
        content,
        'manual',
        {
          protocol: 'auto',
          format: 'auto',
          skipInvalid: true,
          skipDuplicates: true,
          fallbackName: candidate.name,
        },
      );
      setCatalog(next);
      onNotice(`已只读导入「${candidate.name}」，不会修改原 Clash 文件。`);
    } catch (err) {
      onNotice(`导入失败：${t(catalogErrorKey(err))}`, true);
    } finally {
      setCatalogBusy(null);
    }
  };

  const handleRefreshSource = async (sourceId: string) => {
    setCatalogBusy(`refresh-${sourceId}`);
    try {
      const next = await refreshProxyCatalog(`ref-${Date.now()}`, sourceId);
      setCatalog(next);
      onNotice('订阅节点已刷新。');
    } catch (err) {
      onNotice(`刷新失败：${t(catalogErrorKey(err))}`, true);
    } finally {
      setCatalogBusy(null);
    }
  };

  const handleRemoveSource = async (sourceId: string, name: string) => {
    setCatalogBusy(`remove-${sourceId}`);
    try {
      const next = await removeProxyCatalog(sourceId);
      setCatalog(next);
      onNotice(`已删除订阅「${name}」。`);
    } catch (err) {
      onNotice(`删除失败：${t(catalogErrorKey(err))}`, true);
    } finally {
      setCatalogBusy(null);
    }
  };

  // Unified account rows strictly scoped by left sidebar's selectedAgent
  const accountRows = useMemo<UnifiedAccountRow[]>(() => {
    const rows: UnifiedAccountRow[] = [];
    const seen = new Set<string>();
    codexAccounts.forEach((acc) => {
      const label = acc.email || acc.account_name || acc.id;
      const binding = acc.egress_proxy;
      const dedupeKey = `codex:${acc.id}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      rows.push({
        platformId: 'codex',
        accountId: acc.id,
        label,
        sourceId: binding?.sourceId ?? '',
        itemId: binding?.itemId ?? '',
        currentNodeLabel: binding?.name || binding?.selectedName || (binding ? '已绑定出口' : '跟随系统网络'),
      });
    });
    vaultAll.items.forEach((item) => {
      if (item.platformId === 'codex') return;
      const normalizedPlatform =
        item.platformId === 'antigravity_ide' ? 'antigravity' : item.platformId;
      if (!PROXY_ACCOUNT_PLATFORMS.includes(normalizedPlatform as ProxyAccountPlatform)) return;
      const dedupeKey = `${normalizedPlatform}:${item.id}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      const view =
        otherBindings[`${item.platformId}:${item.id}`] ?? otherBindings[dedupeKey];
      const binding = view?.binding;
      rows.push({
        platformId: normalizedPlatform as ProxyAccountPlatform,
        accountId: item.id,
        label: item.label,
        sourceId: binding?.sourceId ?? '',
        itemId: binding?.itemId ?? '',
        currentNodeLabel: binding?.name || binding?.selectedName || (binding ? '已绑定出口' : '跟随系统网络'),
      });
    });
    return rows;
  }, [codexAccounts, otherBindings, vaultAll.items]);

  const visibleRows = useMemo(() => {
    if (effectiveSelectedAgent === 'all') return accountRows;
    return accountRows.filter((row) => row.platformId === effectiveSelectedAgent);
  }, [accountRows, effectiveSelectedAgent]);

  // Scoped observed connections matching selected agent when one is picked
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
        onNotice(`「${row.label}」已切回跟随系统网络。`);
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
      onNotice(`已为「${row.label}」保存独立出口偏好（偏好已切换，既有进程需重启后重新观测）。`);
    } catch (err) {
      onNotice(`绑定失败：${t(catalogErrorKey(err))}`, true);
    } finally {
      setBindingBusyKey(null);
    }
  };

  const handleTestCodexAccount = async (row: UnifiedAccountRow) => {
    if (!externalConfirmed) {
      setAdvancedOpen('external_probe');
      onNotice('请先在下方「查看对外测试内容」确认允许发起外部探测请求。', true);
      return;
    }
    const busyId = `probe:${row.accountId}`;
    setBindingBusyKey(busyId);
    try {
      const res = await testCodexAccountProxy(row.accountId, `probe-${Date.now()}`, null);
      setAccountIpMap((prev) => ({ ...prev, [row.accountId]: `${res.ip} (${res.latencyMs}ms)` }));
      onNotice(`「${row.label}」本次测试请求出口：${res.ip}（${res.latencyMs}ms）`);
    } catch (err) {
      onNotice(`测试失败：${t(catalogErrorKey(err))}`, true);
    } finally {
      setBindingBusyKey(null);
    }
  };

  const handleCopyBypass = async () => {
    if (!hostEnv?.bypassClashRules) return;
    try {
      await navigator.clipboard.writeText(hostEnv.bypassClashRules);
      setCopiedBypass(true);
      window.setTimeout(() => setCopiedBypass(false), 1800);
    } catch {}
  };

  const handleCopyList = async () => {
    try {
      await navigator.clipboard.writeText(blocklist);
      setCopiedList(true);
      window.setTimeout(() => setCopiedList(false), 1800);
    } catch {}
  };

  const supportedNodeCount = (src: ProxyCatalogSource) =>
    src.nodes.filter((n) => n.supported).length;
  const engineReady = Boolean(engineStatus?.installedVersion);
  const engineDownloading = engineInstallActive(engineStatus) || installingEngine;
  const tunActive = Boolean(hostEnv?.tunActive);

  // Honest hero headline: NEVER claim "当前为本机直连网络" when disconnected or unobserved!
  const heroHeadline = !backendLive
    ? '无法读取本机网络'
    : !egressObserve
      ? `暂时无法判断 ${scopeLabel} 的实际出口`
      : staleAgentMark
        ? '所选范围已切换，请重新观察连接'
        : scopedConnections.length === 0
          ? `未观测到 ${scopeLabel} 的活动连接`
          : `已观测到 ${scopedConnections.length} 条 ${scopeLabel} 连接线索`;

  const heroDesc = !backendLive
    ? '当前未连接桌面端，松松不会根据空数据推断「当前直连」或「已接管」。'
    : !egressObserve
      ? `请在 ${scopeLabel} 产生正常请求后点击「重新观察连接」。此操作只读取本机 TCP 表，不发外部请求。`
      : 'TCP 表仅能反映采样时刻的进程与端点，单靠这些信息不能证明最终公网出口。';

  return (
    <div className="ps-stack">
      {/* 1. Honest Hero Banner + Single Offline Observe CTA */}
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
          <span>{diagBusy === 'observe' ? '观察中…' : '重新观察连接'}</span>
        </button>
      </section>

      {uniqueRunningNames.length > 0 && backendLive && (
        <div className="ps-inline-feedback is-warning" role="status">
          <AlertTriangle size={14} />
          <span>
            检测到 <strong>{uniqueRunningNames.join('、')}</strong> 正在运行：修改网络偏好后，既有进程可能沿用旧连接。
          </span>
        </div>
      )}

      {/* 2. Compact 4-Row Evidence Table (PDF Page 3) */}
      <section className="dt-group" aria-label="检查结果">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">检查结果</span>
          <span className="ps-card-meta">
            {backendLive
              ? `${egressObserve ? `${new Date(egressObserve.observedAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ` : ''}仅读取本机信息`
              : '未连接桌面端'}
          </span>
        </div>

        <div className="ps-overview-list">
          {/* Row 1: Outbound Preference */}
          <div className="ps-overview-group">
            <button
              type="button"
              className="ps-overview-row"
              aria-expanded={openRow === 'pref'}
              onClick={() => setOpenRow(openRow === 'pref' ? null : 'pref')}
            >
              <span className="ps-overview-icon"><Globe size={16} /></span>
              <div className="ps-overview-copy">
                <div className="ps-overview-title">出站偏好</div>
                <div className="ps-overview-evidence">
                  {mode === 'follow_host'
                    ? '跟随系统网络。客户端实际出口仍需观测。'
                    : '已启用按账号出口配置模式（可在下方高级选项维护节点）。'}
                </div>
              </div>
              <span className="ps-badge is-info">
                {backendLive ? '已配置' : '未知'}
              </span>
              <span className="ps-overview-action">
                <span>查看偏好</span>
                {openRow === 'pref' ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
            </button>
            {openRow === 'pref' && (
              <div className="ps-overview-detail">
                <div className="ps-egress-mode-grid" role="radiogroup" aria-label="出站偏好">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mode === 'follow_host'}
                    className={`dt-group ps-egress-mode-card${mode === 'follow_host' ? ' is-active' : ''}`}
                    onClick={() => switchMode('follow_host')}
                  >
                    <strong>跟随系统网络</strong>
                    <span className="ps-card-meta">默认尊重系统路由与宿主机 Clash</span>
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={mode === 'per_account'}
                    className={`dt-group ps-egress-mode-card${mode === 'per_account' ? ' is-active' : ''}`}
                    onClick={() => switchMode('per_account')}
                  >
                    <strong>按账号设置出口</strong>
                    <span className="ps-card-meta">为不同 AI 账号配置独立节点偏好</span>
                  </button>
                </div>
                {backendLive && hostEnv?.systemProxyEnabled && hostEnv.systemProxyServer && !tunActive && (
                  <div className="ps-card-head">
                    <span className="ps-card-meta">
                      检测到系统代理 <code>{hostEnv.systemProxyServer}</code>（CLI 工具可能不读取系统代理）。
                    </span>
                    <button
                      type="button"
                      className="dt-btn"
                      disabled={savingFallback}
                      onClick={() => void handleSyncSystemProxy()}
                    >
                      {savingFallback ? '同步中…' : '同步给 CLI 兜底'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Row 2: Client Connections */}
          <div className="ps-overview-group">
            <button
              type="button"
              className="ps-overview-row"
              aria-expanded={openRow === 'conn'}
              onClick={() => setOpenRow(openRow === 'conn' ? null : 'conn')}
            >
              <span className="ps-overview-icon"><Activity size={16} /></span>
              <div className="ps-overview-copy">
                <div className="ps-overview-title">客户端连接</div>
                <div className="ps-overview-evidence">
                  {!backendLive
                    ? '未连接桌面端，无法读取本机 TCP 表。'
                    : !egressObserve
                      ? '尚未执行本机连接采样。'
                      : staleAgentMark
                        ? '切换了所选客户端，先前的采样结果已过期。'
                        : scopedConnections.length === 0
                          ? `采样时未发现 ${scopeLabel} 的活动 TCP 连接。`
                          : `采样到 ${scopedConnections.length} 条连接线索（TCP 表本身不能证明最终公网出口）。`}
                </div>
              </div>
              <span
                className={`ps-badge ${
                  !backendLive || !egressObserve || scopedConnections.length === 0
                    ? 'is-muted'
                    : egressObserve.telemetryDomainHits.length > 0
                      ? 'is-risk'
                      : staleAgentMark
                        ? 'is-warning'
                        : 'is-info'
                }`}
              >
                {!backendLive
                  ? '未知'
                  : !egressObserve
                    ? '未观测到'
                    : staleAgentMark
                      ? '已过期'
                      : egressObserve.telemetryDomainHits.length > 0
                        ? `遥测线索 ${egressObserve.telemetryDomainHits.length}`
                        : scopedConnections.length === 0
                          ? '未观测到'
                          : `${scopedConnections.length} 条线索`}
              </span>
              <span className="ps-overview-action">
                <span>看证据</span>
                {openRow === 'conn' ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
            </button>
            {openRow === 'conn' && (
              <div className="ps-overview-detail">
                {egressObserve?.telemetryDomainHits.length ? (
                  <div className="ps-inline-feedback is-risk">
                    <AlertTriangle size={14} />
                    <span>内置分流内存日志检测到遥测域名命中：{egressObserve.telemetryDomainHits.join('、')}</span>
                  </div>
                ) : null}
                {scopedConnections.length > 0 ? (
                  <div className="ps-file-list">
                    {scopedConnections.slice(0, 30).map((conn, idx) => (
                      <div key={`${conn.pid}-${conn.remoteAddr}-${conn.remotePort}-${idx}`} className="ps-file-row">
                        <span>
                          <span className="dt-tag" style={{ marginRight: 6 }}>{conn.client}</span>
                          <code className="dt-row-mono">PID {conn.pid} → {conn.remoteAddr}:{conn.remotePort}</code>
                        </span>
                        <span className="ps-badge is-muted">
                          {conn.classification === 'via_local_proxy'
                            ? '指向本机端口'
                            : conn.classification === 'local_ipc'
                              ? '本机通信'
                              : tunActive
                                ? '远端（检测到 TUN 线索）'
                                : '远端连接线索'}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="ps-card-meta">
                    无活动连接记录。本地端口、虚拟网卡或代理配置都只能作为线索，没有流量时不显示绿色通过。
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Row 3: Proxy Unavailable Behavior */}
          <div className="ps-overview-group">
            <button
              type="button"
              className="ps-overview-row"
              aria-expanded={openRow === 'kill'}
              onClick={() => setOpenRow(openRow === 'kill' ? null : 'kill')}
            >
              <span className="ps-overview-icon"><ShieldAlert size={16} /></span>
              <div className="ps-overview-copy">
                <div className="ps-overview-title">代理不可用时</div>
                <div className="ps-overview-evidence">
                  {killSwitchReport
                    ? killSwitchReport.summary
                    : '本项探测只验证松松自己的测试请求，未覆盖客户端自身行为。'}
                </div>
              </div>
              <span
                className={`ps-badge ${
                  !killSwitchReport
                    ? 'is-muted'
                    : killSwitchReport.verdict === 'verified_fail_closed'
                      ? 'is-info'
                      : killSwitchReport.verdict === 'config_warning'
                        ? 'is-warning'
                        : 'is-risk'
                }`}
              >
                {!killSwitchReport
                  ? '未测试'
                  : killSwitchReport.verdict === 'verified_fail_closed'
                    ? '松松探测已阻断'
                    : killSwitchReport.verdict === 'config_warning'
                      ? '有配置提醒'
                      : '探测异常'}
              </span>
              <span className="ps-overview-action">
                <span>看范围</span>
                {openRow === 'kill' ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
            </button>
            {openRow === 'kill' && (
              <div className="ps-overview-detail">
                <div className="ps-card-head">
                  <span className="ps-card-meta">
                    临时打开并立即关闭本地回环端口，验证松松的测试请求不会静默回退直连。不代表所有 AI 客户端都会拒绝直连。
                  </span>
                  <button
                    type="button"
                    className="dt-btn"
                    disabled={!backendLive || diagBusy !== null}
                    onClick={() => void handleRunKillSwitch()}
                  >
                    {diagBusy === 'kill' ? '测试中…' : '运行松松探测'}
                  </button>
                </div>
                {killSwitchReport && (
                  <div className="ps-file-list">
                    {killSwitchReport.checks.map((c) => (
                      <div key={c.id} className="ps-file-row">
                        <span className="ps-card-meta"><strong>{c.label}</strong>：{c.detail}</span>
                        <span className={`ps-badge ${c.severity === 'ok' ? 'is-info' : c.severity === 'warning' ? 'is-warning' : 'is-risk'}`}>
                          {c.passed ? '已核对' : '注意'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Row 4: DNS Resolution */}
          <div className="ps-overview-group">
            <button
              type="button"
              className="ps-overview-row"
              aria-expanded={openRow === 'dns'}
              onClick={() => setOpenRow(openRow === 'dns' ? null : 'dns')}
            >
              <span className="ps-overview-icon"><ExternalLink size={16} /></span>
              <div className="ps-overview-copy">
                <div className="ps-overview-title">域名解析</div>
                <div className="ps-overview-evidence">
                  {dnsReport
                    ? dnsReport.detail
                    : '尚未检查本机解析环境，无法判断客户端如何解析域名。'}
                </div>
              </div>
              <span
                className={`ps-badge ${
                  !dnsReport
                    ? 'is-muted'
                    : dnsReport.verdict === 'dns_unreachable'
                      ? 'is-risk'
                      : 'is-info'
                }`}
              >
                {!dnsReport
                  ? '未测试'
                  : dnsReport.systemDnsResult === 'fake_ip'
                    ? '检测到 Fake-IP'
                    : dnsReport.dohReachable
                      ? 'DoH 可达（未证客户端）'
                      : '仅本机结果'}
              </span>
              <span className="ps-overview-action">
                <span>看范围</span>
                {openRow === 'dns' ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </span>
            </button>
            {openRow === 'dns' && (
              <div className="ps-overview-detail">
                <div className="ps-card-head">
                  <span className="ps-card-meta">
                    外部 DoH 探测会访问 223.5.5.5 / 1.1.1.1，需先确认「查看对外测试内容」。DoH 可达不代表客户端正在使用 DoH。
                  </span>
                  <button
                    type="button"
                    className="dt-btn"
                    disabled={!backendLive || diagBusy !== null}
                    onClick={() => {
                      if (!externalConfirmed) {
                        setAdvancedOpen('external_probe');
                        onNotice('请先在下方确认允许发起外部探测请求。', true);
                        return;
                      }
                      void handleRunDnsCheck();
                    }}
                  >
                    {diagBusy === 'dns' ? '检查中…' : '运行域名解析检查'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 3. Optional Advanced Options (PDF Page 3) */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">高级选项</span>
          <span className="ps-card-meta">可选</span>
        </div>
        <div className="ps-adv-links">
          <button
            type="button"
            className={`ps-adv-link${advancedOpen === 'accounts' ? ' is-active' : ''}`}
            onClick={() => setAdvancedOpen(advancedOpen === 'accounts' ? null : 'accounts')}
          >
            按账号设置出口 ›
          </button>
          <button
            type="button"
            className={`ps-adv-link${advancedOpen === 'nic_vpn' ? ' is-active' : ''}`}
            onClick={() => setAdvancedOpen(advancedOpen === 'nic_vpn' ? null : 'nic_vpn')}
          >
            网卡与 VPN ›
          </button>
          <button
            type="button"
            className={`ps-adv-link${advancedOpen === 'external_probe' ? ' is-active' : ''}`}
            onClick={() => setAdvancedOpen(advancedOpen === 'external_probe' ? null : 'external_probe')}
          >
            查看对外测试内容 ›
          </button>
        </div>

        {/* Advanced Panel: Per-Account Egress Routing */}
        {advancedOpen === 'accounts' && (
          <div className="ps-overview-detail">
            {backendLive && !engineReady && (
              <div className="ps-detail-card">
                <div className="ps-card-head">
                  <strong>先准备轻量分流内核（Mihomo）</strong>
                  <button
                    type="button"
                    className="dt-btn-primary"
                    disabled={engineDownloading}
                    onClick={() => void handleInstallEngine()}
                  >
                    {engineDownloading && <Loader2 size={13} className="spin" />}
                    <span>{engineDownloading ? '安装中…' : '一键安装内核'}</span>
                  </button>
                </div>
                <span className="ps-card-meta">仅在多账号独立出口模式下使用，不修改你的宿主机 Clash 配置。</span>
              </div>
            )}

            <div className="ps-detail-card">
              <div className="ps-card-head">
                <strong>节点来源（订阅链接 / 本机 Clash 只读导入）</strong>
                <button
                  type="button"
                  className="dt-btn"
                  disabled={!backendLive || scanningClash || catalogBusy !== null}
                  onClick={() => void handleScanLocalClash()}
                >
                  <FolderSearch size={13} />
                  <span>{scanningClash ? '扫描中…' : '从本机 Clash 读取'}</span>
                </button>
              </div>
              <div className="ps-sub-import-row">
                <input
                  type="text"
                  className="dt-input"
                  style={{ width: 140 }}
                  value={subName}
                  onChange={(e) => setSubName(e.target.value)}
                  placeholder="备注名（可选）"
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
                          一键导入
                        </button>
                      </div>
                    ))
                  ) : (
                    <div className="ps-card-meta">未在默认目录找到本机 Clash 配置。</div>
                  )}
                </div>
              )}
              {catalog.sources.length > 0 && (
                <div className="ps-source-list">
                  {catalog.sources.map((src) => (
                    <div key={src.id} className="ps-source-row">
                      <div className="ps-card-head-left">
                        <strong>{src.name}</strong>
                        <span className="dt-tag">{supportedNodeCount(src)} 个可用节点</span>
                      </div>
                      <div className="ps-btn-row">
                        {src.kind === 'subscription' && (
                          <button type="button" className="dt-btn" onClick={() => void handleRefreshSource(src.id)}>
                            刷新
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

            <div className="ps-detail-card">
              <div className="ps-card-head">
                <strong>账号出口偏好</strong>
                <span className="dt-tag">
                  {effectiveSelectedAgent === 'all'
                    ? `全部账号（${visibleRows.length}）`
                    : `仅显示 ${getPlatformLabel(effectiveSelectedAgent, t)}（${visibleRows.length}）`}
                </span>
              </div>
              {visibleRows.length > 0 ? (
                visibleRows.map((row) => {
                  const key = `${row.platformId}:${row.accountId}`;
                  const selectedVal = row.sourceId && row.itemId ? `${row.sourceId}::${row.itemId}` : '';
                  const busy = bindingBusyKey === key || bindingBusyKey === `probe:${row.accountId}`;
                  const tested = accountIpMap[row.accountId];
                  return (
                    <div className="ps-file-row" key={key}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        {renderPlatformIcon(row.platformId, 14)}
                        <span>{row.label}</span>
                        <span className={`ps-badge ${selectedVal ? 'is-info' : 'is-muted'}`}>
                          {row.currentNodeLabel}
                        </span>
                        {tested && <span className="dt-tag">{tested}</span>}
                      </span>
                      <div className="ps-btn-row">
                        <select
                          className="dt-select"
                          aria-label={`为 ${row.label} 选择出口`}
                          disabled={busy || !backendLive}
                          value={selectedVal}
                          onChange={(e) => void handleBindAccount(row, e.target.value)}
                        >
                          <option value="">跟随系统网络</option>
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
                          <button type="button" className="dt-btn" disabled={busy} onClick={() => void handleTestCodexAccount(row)}>
                            测外部出口
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="ps-card-meta">
                  {!backendLive
                    ? '连接桌面端后即可读取你的账号并设置出口偏好。'
                    : effectiveSelectedAgent !== 'all'
                      ? `「${getPlatformLabel(effectiveSelectedAgent, t)}」暂未导入账号。`
                      : '暂未检测到已导入的 AI 账号。'}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Advanced Panel: NIC, VPN & Blocklist */}
        {advancedOpen === 'nic_vpn' && (
          <div className="ps-overview-detail">
            <div className="ps-card-head">
              <div className="dt-row-info">
                <span className="dt-row-label">默认尊重系统路由；手动绕过 Clash TUN（高级）</span>
                <span className="dt-row-desc">
                  多个网卡或 VPN 并存时，手动指定物理网卡可能影响内网访问；随时可关闭以恢复默认系统路由。
                </span>
              </div>
              <div className="ps-btn-row">
                <select
                  className="dt-select"
                  disabled={!backendLive || !tunBypass.enabled}
                  value={tunBypass.interfaceName ?? ''}
                  onChange={(e) => void handleToggleTunBypass(tunBypass.enabled, e.target.value || null)}
                >
                  <option value="">自动选择{hostEnv?.recommendedPhysicalInterface ? `（${hostEnv.recommendedPhysicalInterface}）` : ''}</option>
                  {(hostEnv?.physicalInterfaces ?? []).map((nic) => (
                    <option key={nic} value={nic}>{nic}</option>
                  ))}
                </select>
                <button
                  type="button"
                  role="switch"
                  aria-checked={tunBypass.enabled}
                  aria-label="手动绕过 TUN"
                  className="dt-switch"
                  disabled={!backendLive}
                  onClick={() => void handleToggleTunBypass(!tunBypass.enabled, tunBypass.interfaceName ?? null)}
                />
              </div>
            </div>

            <div className="ps-inline-inputs">
              <input
                type="text"
                className="dt-input dt-input-mono"
                style={{ width: 240 }}
                value={fallbackProxyUrl}
                onChange={(e) => setFallbackProxyUrl(e.target.value)}
                placeholder="CLI 兜底代理 http://127.0.0.1:7897"
                disabled={!backendLive}
              />
              <button type="button" className="dt-btn" disabled={!backendLive || savingFallback} onClick={() => void handleSaveFallbackProxy()}>
                保存兜底代理
              </button>
            </div>

            {hostEnv?.bypassClashRules && (
              <details className="ps-details">
                <summary className="ps-details-summary">复制宿主机 Clash 放行规则（兜底用）</summary>
                <div className="ps-details-body">
                  <div className="ps-card-head">
                    <span className="ps-card-meta">仅放行松松内置分流进程，不影响你日常流量。</span>
                    <button type="button" className="dt-btn" onClick={() => void handleCopyBypass()}>
                      {copiedBypass ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copiedBypass ? '已复制' : '复制'}</span>
                    </button>
                  </div>
                  <pre className="dt-code">{hostEnv.bypassClashRules}</pre>
                </div>
              </details>
            )}

            <details className="ps-details">
              <summary className="ps-details-summary">纯遥测域名屏蔽清单（Clash / Hosts / 域名）</summary>
              <div className="ps-details-body">
                <div className="ps-block-head">
                  <span className="ps-card-meta">仅拦截常见统计上报域名，不影响正常 AI 请求。</span>
                  <div className="ps-btn-row">
                    <div className="dt-segmented">
                      {(['clash', 'hosts', 'domains'] as const).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          className={`dt-seg-btn${blockFormat === fmt ? ' is-active' : ''}`}
                          onClick={() => setBlockFormat(fmt)}
                        >
                          {fmt === 'clash' ? 'Clash' : fmt === 'hosts' ? 'Hosts' : '域名'}
                        </button>
                      ))}
                    </div>
                    <button type="button" className="dt-btn" onClick={() => void handleCopyList()}>
                      {copiedList ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copiedList ? '已复制' : '复制'}</span>
                    </button>
                  </div>
                </div>
                <pre className="dt-code">{blocklist || '# 加载中…'}</pre>
              </div>
            </details>
          </div>
        )}

        {/* Advanced Panel: Explicit External Probe Confirmation */}
        {advancedOpen === 'external_probe' && (
          <div className="ps-overview-detail">
            <div className="ps-card-meta">
              默认情况下松松只读取本机信息。以下外部测试会联系第三方服务并暴露本次测试请求的公网 IP（仅测试松松自身请求，不证明客户端行为）：
              <br />• 出口 IP 测试：<code>api.ipify.org</code> / <code>ifconfig.me</code>
              <br />• 加密 DoH 探测：<code>223.5.5.5/resolve</code> / <code>1.1.1.1/dns-query</code>
            </div>
            <label className="ps-preview-check" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={externalConfirmed}
                onChange={(e) => setExternalConfirmed(e.target.checked)}
              />
              <span className="ps-card-meta">我已了解上述服务可见信息，允许发起本次外部测试。</span>
            </label>
            <div className="ps-btn-row">
              <button
                type="button"
                className="dt-btn"
                disabled={!backendLive || !externalConfirmed || diagBusy !== null}
                onClick={() => void handleTestCurrentIp()}
              >
                {diagBusy === 'ip' ? '探测中…' : '测松松本次出口 IP'}
              </button>
              <button
                type="button"
                className="dt-btn"
                disabled={!backendLive || !externalConfirmed || diagBusy !== null}
                onClick={() => void handleRunDnsCheck()}
              >
                {diagBusy === 'dns' ? '探测中…' : '测加密 DoH 可达性'}
              </button>
              {ipResult?.ok && ipResult.ip && (
                <span className="dt-tag">上次测试请求出口：{ipResult.ip}（{ipResult.latencyMs}ms）</span>
              )}
            </div>
          </div>
        )}
      </section>

      <div className="ps-overview-footer">
        <span>外部测试需要另行确认。切换网络后，之前的观测结果会保留时间并标记为已过期。</span>
      </div>
    </div>
  );
}
