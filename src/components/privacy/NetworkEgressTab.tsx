import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  Check,
  Copy,
  Download,
  FolderSearch,
  Globe,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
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
const EGRESS_MODE_STORAGE_KEY = 'songsong.egress_mode.v1';

interface NetworkEgressTabProps {
  selectedAgent: PlatformId | 'all';
  selectedAccountId: string | null;
  runningClients?: RunningClientWarning[];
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

function loadSavedMode(): EgressMode | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(EGRESS_MODE_STORAGE_KEY);
    return raw === 'follow_host' || raw === 'per_account' ? raw : null;
  } catch {
    return null;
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
  selectedAccountId,
  runningClients = [],
  onNotice,
}: NetworkEgressTabProps) {
  const { t } = useTranslation();
  const tauriLive = isTauriRuntime();

  const [mode, setMode] = useState<EgressMode>(() => loadSavedMode() ?? 'follow_host');
  const [hostEnv, setHostEnv] = useState<HostProxyConflictReport | null>(null);
  const [checkingHost, setCheckingHost] = useState(false);
  const [tunBypass, setTunBypass] = useState<TunBypassConfig>({
    enabled: true,
    interfaceName: null,
    updatedAt: 0,
  });

  // Quick egress IP test
  const [ipResult, setIpResult] = useState<EgressIpTestResult | null>(null);
  const [testingIp, setTestingIp] = useState(false);
  const [fallbackProxyUrl, setFallbackProxyUrl] = useState('');
  const [savingFallback, setSavingFallback] = useState(false);

  // Per-account Mihomo state
  const [engineStatus, setEngineStatus] = useState<EngineInstallStatus | null>(null);
  const [installingEngine, setInstallingEngine] = useState(false);
  const [catalog, setCatalog] = useState<ProxyCatalog>({ sources: [] });
  const [subUrl, setSubUrl] = useState('');
  const [subName, setSubName] = useState('');
  const [catalogBusy, setCatalogBusy] = useState<string | null>(null);

  // Local Clash read-only discovery
  const [clashCandidates, setClashCandidates] = useState<LocalClashProfileCandidate[]>([]);
  const [scanningClash, setScanningClash] = useState(false);
  const [clashScanned, setClashScanned] = useState(false);
  const [copiedBypass, setCopiedBypass] = useState(false);

  // Accounts & bindings
  const codexAccounts = useCodexAccountStore((s) => s.accounts);
  const codexAccountsLoaded = useCodexAccountStore((s) => s.accountsLoaded);
  const fetchCodexAccounts = useCodexAccountStore((s) => s.fetchAccounts);
  const updateCodexEgress = useCodexAccountStore((s) => s.updateAccountEgressProxy);
  const vaultAll = useVaultAccounts('all');

  const [platformFilter, setPlatformFilter] = useState<ProxyAccountPlatform | 'all'>(() =>
    selectedAgent !== 'all' && PROXY_ACCOUNT_PLATFORMS.includes(selectedAgent as ProxyAccountPlatform)
      ? (selectedAgent as ProxyAccountPlatform)
      : 'all',
  );
  const [otherBindings, setOtherBindings] = useState<Record<string, AntigravityProxyView>>({});
  const [bindingBusyKey, setBindingBusyKey] = useState<string | null>(null);
  const [accountIpMap, setAccountIpMap] = useState<Record<string, string>>({});

  // Collapsible pure telemetry blocklist
  const [blockFormat, setBlockFormat] = useState<'clash' | 'hosts' | 'domains'>('clash');
  const [blocklist, setBlocklist] = useState('');
  const [copiedList, setCopiedList] = useState(false);

  // Network leak diagnostics (kill switch, DNS path, driverless per-PID egress observation)
  const [killSwitchReport, setKillSwitchReport] = useState<KillSwitchVerifyReport | null>(null);
  const [dnsReport, setDnsReport] = useState<DnsPathVerifyReport | null>(null);
  const [egressObserve, setEgressObserve] = useState<ProcessEgressObserveReport | null>(null);
  const [diagBusy, setDiagBusy] = useState<'kill' | 'dns' | 'observe' | 'all' | null>(null);

  const uniqueRunningNames = useMemo(
    () => Array.from(new Set(runningClients.map((c) => c.client))),
    [runningClients],
  );

  const loadHostAndConfig = useCallback(async () => {
    setCheckingHost(true);
    try {
      const [env, bypass, globalProxy] = await Promise.all([
        inspectHostProxyEnv(),
        getTunBypassConfig().catch(() => ({ enabled: true, interfaceName: null, updatedAt: 0 })),
        getGlobalProxyConfig().catch(() => ({ enabled: false, url: '', no_proxy: 'localhost,127.0.0.1' })),
      ]);
      setHostEnv(env);
      setTunBypass(bypass);
      setFallbackProxyUrl(globalProxy.url || '');
    } catch {
      // Keep previous snapshot on transient failure
    } finally {
      setCheckingHost(false);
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
      if (loadSavedMode() === null && cat.sources.length > 0) {
        setMode('per_account');
      }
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
        } catch {
          // Ignore platforms that have no proxy bindings yet
        }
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

  // Poll engine install status while active
  useEffect(() => {
    if (!tauriLive || !engineInstallActive(engineStatus)) return;
    const timer = window.setInterval(() => {
      void getCodexProxyEngineStatus()
        .then((next) => {
          setEngineStatus(next);
          if (!engineInstallActive(next)) {
            setInstallingEngine(false);
          }
        })
        .catch(() => {});
    }, 1000);
    return () => window.clearInterval(timer);
  }, [engineStatus, tauriLive]);

  const switchMode = (next: EgressMode) => {
    setMode(next);
    saveMode(next);
  };

  const handleTestCurrentIp = async () => {
    setTestingIp(true);
    try {
      const useSysProxy = Boolean(!hostEnv?.tunActive && hostEnv?.systemProxyEnabled && hostEnv.systemProxyServer);
      const proxyAddr = useSysProxy ? normalizeProxyUrl(hostEnv!.systemProxyServer!) : undefined;
      const res = await testEgressIp(useSysProxy, proxyAddr);
      setIpResult(res);
      onNotice(
        res.ok
          ? `当前出口 IP：${res.ip}（${res.latencyMs}ms）`
          : res.error || '测试出口 IP 失败，请检查网络或代理设置。',
        !res.ok,
      );
    } finally {
      setTestingIp(false);
    }
  };

  const handleSyncSystemProxy = async () => {
    if (!hostEnv?.systemProxyServer) return;
    const normalized = normalizeProxyUrl(hostEnv.systemProxyServer);
    setSavingFallback(true);
    try {
      await saveGlobalProxyConfig({
        enabled: true,
        url: normalized,
        no_proxy: 'localhost,127.0.0.1',
      });
      setFallbackProxyUrl(normalized);
      onNotice(`已把系统代理 ${normalized} 同步给命令行兜底（重启 CLI 后生效）。`);
    } catch (err) {
      onNotice(`同步失败：${String(err)}`, true);
    } finally {
      setSavingFallback(false);
    }
  };

  const handleSaveFallbackProxy = async () => {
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
          : '已清除兜底代理，切回默认直连。',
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
          ? `已开启自动绕过宿主机 TUN${saved.interfaceName ? `（绑定网卡：${saved.interfaceName}）` : '（自动选物理网卡）'}。`
          : '已关闭自动绕过宿主机 TUN。',
      );
    } catch (err) {
      setTunBypass(prev);
      onNotice(`保存失败：${String(err)}`, true);
    }
  };

  const handleInstallEngine = async () => {
    if (!tauriLive) {
      onNotice('请在桌面端安装轻量分流内核。', true);
      return;
    }
    setInstallingEngine(true);
    try {
      const status = await installCodexProxyEngine(null);
      setEngineStatus(status);
      onNotice('正在后台下载并校验轻量分流内核（Mihomo），完成后即可分流。');
    } catch (err) {
      setInstallingEngine(false);
      onNotice(`安装内核失败：${String(err)}`, true);
    }
  };

  const handleImportSubscription = async () => {
    const url = subUrl.trim();
    if (!url) {
      onNotice('请先粘贴订阅链接。', true);
      return;
    }
    if (!tauriLive) {
      onNotice('请在桌面端导入订阅链接。', true);
      return;
    }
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
      onNotice('订阅导入成功！现在可以直接在下方给每个账号选节点。');
    } catch (err) {
      onNotice(`导入失败：${t(catalogErrorKey(err))}`, true);
    } finally {
      setCatalogBusy(null);
    }
  };

  const handleScanLocalClash = async () => {
    if (!tauriLive) {
      onNotice('请在桌面端扫描本机 Clash 配置。', true);
      return;
    }
    setScanningClash(true);
    setClashScanned(true);
    try {
      const list = await discoverLocalClashProfiles();
      setClashCandidates(list);
      if (list.length === 0) {
        onNotice('未在常见目录找到 Clash 配置，可以直接粘贴订阅链接导入。');
      }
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
      onNotice(`已从 ${candidate.client} 只读导入「${candidate.name}」，不会修改你原来的 Clash 文件。`);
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

  // Build unified account rows across Codex & other supported platforms
  const accountRows = useMemo<UnifiedAccountRow[]>(() => {
    const rows: UnifiedAccountRow[] = [];
    codexAccounts.forEach((acc) => {
      const label = acc.email || acc.account_name || acc.id;
      const binding = acc.egress_proxy;
      rows.push({
        platformId: 'codex',
        accountId: acc.id,
        label,
        sourceId: binding?.sourceId ?? '',
        itemId: binding?.itemId ?? '',
        currentNodeLabel: binding?.name || binding?.selectedName || (binding ? '已绑定出口' : '跟随本机网络'),
      });
    });
    vaultAll.items.forEach((item) => {
      if (item.platformId === 'codex') return;
      if (!PROXY_ACCOUNT_PLATFORMS.includes(item.platformId as ProxyAccountPlatform)) return;
      const view = otherBindings[`${item.platformId}:${item.id}`];
      const binding = view?.binding;
      rows.push({
        platformId: item.platformId as ProxyAccountPlatform,
        accountId: item.id,
        label: item.label,
        sourceId: binding?.sourceId ?? '',
        itemId: binding?.itemId ?? '',
        currentNodeLabel: binding?.name || binding?.selectedName || (binding ? '已绑定出口' : '跟随本机网络'),
      });
    });
    return rows;
  }, [codexAccounts, otherBindings, vaultAll.items]);

  const availablePlatforms = useMemo(
    () => Array.from(new Set(accountRows.map((r) => r.platformId))),
    [accountRows],
  );

  const visibleRows = useMemo(() => {
    return accountRows.filter((row) => {
      if (selectedAccountId && row.accountId === selectedAccountId && (selectedAgent === 'all' || row.platformId === selectedAgent)) {
        return true;
      }
      if (platformFilter !== 'all' && row.platformId !== platformFilter) return false;
      return true;
    });
  }, [accountRows, platformFilter, selectedAccountId, selectedAgent]);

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
        onNotice(`「${row.label}」已切回跟随本机网络。`);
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
      onNotice(`已为「${row.label}」绑定独立出口（重启对应客户端后生效）。`);
    } catch (err) {
      onNotice(`绑定失败：${t(catalogErrorKey(err))}`, true);
    } finally {
      setBindingBusyKey(null);
    }
  };

  const handleTestCodexAccount = async (row: UnifiedAccountRow) => {
    const busyId = `probe:${row.accountId}`;
    setBindingBusyKey(busyId);
    try {
      const res = await testCodexAccountProxy(row.accountId, `probe-${Date.now()}`, null);
      setAccountIpMap((prev) => ({ ...prev, [row.accountId]: `${res.ip} (${res.latencyMs}ms)` }));
      onNotice(`「${row.label}」实测出口 IP：${res.ip}（${res.latencyMs}ms）`);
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
      onNotice('已复制 Clash 放行规则（兜底用）。');
    } catch {}
  };

  const handleCopyList = async () => {
    try {
      await navigator.clipboard.writeText(blocklist);
      setCopiedList(true);
      window.setTimeout(() => setCopiedList(false), 1800);
    } catch {}
  };

  const handleRunKillSwitch = async () => {
    if (!tauriLive) {
      onNotice('请在桌面端运行断网拦截实测。', true);
      return;
    }
    setDiagBusy('kill');
    try {
      const res = await verifyKillSwitch();
      setKillSwitchReport(res);
      onNotice(res.summary, !res.ok);
    } catch (err) {
      onNotice(`断网拦截自检失败：${String(err)}`, true);
    } finally {
      setDiagBusy(null);
    }
  };

  const handleRunDnsCheck = async () => {
    if (!tauriLive) {
      onNotice('请在桌面端核验 DNS 路径。', true);
      return;
    }
    setDiagBusy('dns');
    try {
      const res = await verifyDnsPath();
      setDnsReport(res);
      onNotice(res.summary, res.verdict === 'dns_unreachable' || res.verdict === 'host_tun_fake_ip');
    } catch (err) {
      onNotice(`DNS 核验失败：${String(err)}`, true);
    } finally {
      setDiagBusy(null);
    }
  };

  const handleRunObserve = async () => {
    if (!tauriLive) {
      onNotice('请在桌面端扫描 AI 进程外联。', true);
      return;
    }
    setDiagBusy('observe');
    try {
      const res = await observeClientConnections();
      setEgressObserve(res);
      onNotice(res.summary, res.telemetryDomainHits.length > 0);
    } catch (err) {
      onNotice(`扫描 AI 外联失败：${String(err)}`, true);
    } finally {
      setDiagBusy(null);
    }
  };

  const handleRunAllDiagnostics = async () => {
    if (!tauriLive) {
      onNotice('请在桌面端运行网络防漏体检。', true);
      return;
    }
    setDiagBusy('all');
    try {
      const [ks, dns, obs] = await Promise.all([
        verifyKillSwitch(),
        verifyDnsPath(),
        observeClientConnections(),
      ]);
      setKillSwitchReport(ks);
      setDnsReport(dns);
      setEgressObserve(obs);
      const hasAlert = !ks.ok || dns.verdict === 'dns_unreachable' || obs.telemetryDomainHits.length > 0;
      onNotice(hasAlert ? '体检完成，发现需留意的项目，请查看下方结果。' : '三项网络防漏体检已完成。', hasAlert);
    } catch (err) {
      onNotice(`网络体检失败：${String(err)}`, true);
    } finally {
      setDiagBusy(null);
    }
  };

  const engineReady = Boolean(engineStatus?.installedVersion);
  const engineDownloading = engineInstallActive(engineStatus) || installingEngine;
  const tunActive = Boolean(hostEnv?.tunActive);
  const activePhysicalNic = tunBypass.interfaceName || hostEnv?.recommendedPhysicalInterface || '';

  const statusHeadline = !hostEnv
    ? '正在识别本机网络与 Clash 状态…'
    : hostEnv.tunActive
      ? '检测到本机 Clash（TUN 模式）'
      : hostEnv.systemProxyEnabled && hostEnv.systemProxyServer
        ? `检测到本机系统代理（${hostEnv.systemProxyServer}）`
        : hostEnv.clashProcesses.length > 0
          ? `检测到本机代理软件（${hostEnv.clashProcesses[0]}）`
          : '当前为本机直连网络';

  const supportedNodeCount = (src: ProxyCatalogSource) =>
    src.nodes.filter((n) => n.supported).length;

  return (
    <div className="ps-stack">
      {/* 1. Compact Live Network Status Strip */}
      <section
        className={`dt-group ps-net-status-strip${
          hostEnv?.tunActive && !tunBypass.enabled && mode === 'per_account' ? ' is-warn' : ''
        }`}
      >
        <div className="ps-compact-intro-left">
          <Globe size={16} style={{ color: 'var(--dt-accent)', flexShrink: 0 }} />
          <strong>{statusHeadline}</strong>
          {hostEnv?.tunActive && tunBypass.enabled && activePhysicalNic && mode === 'per_account' && (
            <span className="ps-badge is-safe">已自动绕过 TUN</span>
          )}
          {ipResult?.ok && ipResult.ip && (
            <span className="dt-tag">
              出口 {ipResult.ip} · {ipResult.latencyMs}ms
            </span>
          )}
        </div>
        <div className="ps-btn-row">
          <button
            type="button"
            className="dt-btn"
            disabled={testingIp || !tauriLive}
            onClick={() => void handleTestCurrentIp()}
          >
            {testingIp ? '检测中…' : '测当前出口 IP'}
          </button>
          <button
            type="button"
            className="dt-btn"
            disabled={checkingHost}
            onClick={() => void loadHostAndConfig()}
          >
            <RefreshCw size={12} className={checkingHost ? 'spin' : undefined} />
            <span>重新检测</span>
          </button>
        </div>
      </section>

      {/* Running-Client Restart Reminder */}
      {uniqueRunningNames.length > 0 && (
        <div className="ps-restart-banner" role="status">
          <div className="ps-restart-banner-text">
            <AlertTriangle size={15} style={{ color: 'var(--dt-warn)', flexShrink: 0 }} />
            <span>
              修改代理或分流节点后，请彻底退出再重开 <strong>{uniqueRunningNames.join('、')}</strong>，避免沿用旧连接。
            </span>
          </div>
        </div>
      )}

      {/* 2. Two-Choice Mode Selector */}
      <section className="ps-egress-mode-grid" role="radiogroup" aria-label="上网出口模式">
        <button
          type="button"
          role="radio"
          aria-checked={mode === 'follow_host'}
          className={`dt-group ps-egress-mode-card${mode === 'follow_host' ? ' is-active' : ''}`}
          onClick={() => switchMode('follow_host')}
        >
          <div className="ps-card-head">
            <strong>跟着本机 Clash / 网络走</strong>
            <span className="ps-badge is-safe">默认 · 零配置</span>
          </div>
          <span className="ps-muted-text">
            适合日常使用：你本机开着 Clash 就直接用它，不需要再导一份订阅。
          </span>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={mode === 'per_account'}
          className={`dt-group ps-egress-mode-card${mode === 'per_account' ? ' is-active' : ''}`}
          onClick={() => switchMode('per_account')}
        >
          <div className="ps-card-head">
            <strong>多账号独立出口</strong>
            <span className="ps-badge is-info">按需开启</span>
          </div>
          <span className="ps-muted-text">
            给不同 AI 账号绑不同节点（如 A 号走日本、B 号走美国），多开不串 IP。
          </span>
        </button>
      </section>

      {/* 3A. Mode 1: Follow Host Clash / Network */}
      {mode === 'follow_host' && (
        <section className="dt-group ps-card">
          {tunActive ? (
            <div className="ps-card-head">
              <div className="ps-compact-intro-left">
                <ShieldCheck size={16} style={{ color: 'var(--dt-ok)', flexShrink: 0 }} />
                <span>
                  你的 Clash TUN 已自动接管全机流量（桌面端和命令行都会自动走它），这里不用做任何额外设置。
                </span>
              </div>
              <button
                type="button"
                className="dt-btn-primary"
                disabled={testingIp || !tauriLive}
                onClick={() => void handleTestCurrentIp()}
              >
                {testingIp ? '检测中…' : '测一下当前出口 IP'}
              </button>
            </div>
          ) : hostEnv?.systemProxyEnabled && hostEnv.systemProxyServer ? (
            <div className="ps-card-head">
              <div className="ps-compact-intro-left">
                <Globe size={16} style={{ color: 'var(--dt-accent)', flexShrink: 0 }} />
                <span>
                  桌面端一般会自动走系统代理（<code>{hostEnv.systemProxyServer}</code>），但 Codex / Claude 等命令行可能不读系统代理。点右侧按钮一键同步兜底。
                </span>
              </div>
              <button
                type="button"
                className="dt-btn-primary"
                disabled={savingFallback || !tauriLive}
                onClick={() => void handleSyncSystemProxy()}
              >
                {savingFallback ? '同步中…' : '同步系统代理给 CLI'}
              </button>
            </div>
          ) : (
            <>
              <div className="ps-muted-text">
                当前为直连网络。如果你平时只用一个账号，直接打开自己的代理软件即可；需要单独给命令行配一个兜底代理时，在下面展开填写。
              </div>
              <details className="ps-details">
                <summary className="ps-details-summary">给命令行单独填一个兜底代理地址</summary>
                <div className="ps-details-body">
                  <div className="ps-inline-inputs">
                    <input
                      type="text"
                      className="dt-input dt-input-mono"
                      style={{ width: 260 }}
                      value={fallbackProxyUrl}
                      onChange={(e) => setFallbackProxyUrl(e.target.value)}
                      placeholder="http://127.0.0.1:7897"
                    />
                    <button
                      type="button"
                      className="dt-btn-primary"
                      disabled={savingFallback || !tauriLive}
                      onClick={() => void handleSaveFallbackProxy()}
                    >
                      {savingFallback ? '保存中…' : '保存兜底代理'}
                    </button>
                  </div>
                </div>
              </details>
            </>
          )}
        </section>
      )}

      {/* 3B. Mode 2: Native ELI5 Per-Account Routing (powered by existing Mihomo backend) */}
      {mode === 'per_account' && (
        <div className="ps-stack">
          {/* Engine Ready Banner (only when Mihomo binary missing or installing) */}
          {tauriLive && !engineReady && (
            <section className="dt-group ps-card">
              <div className="ps-card-head">
                <div className="ps-card-head-left">
                  <Download size={15} style={{ color: 'var(--dt-accent)' }} />
                  <span className="ps-card-title">先准备轻量分流内核（Mihomo）</span>
                </div>
                <button
                  type="button"
                  className="dt-btn-primary"
                  disabled={engineDownloading}
                  onClick={() => void handleInstallEngine()}
                >
                  {engineDownloading && <Loader2 size={13} className="spin" />}
                  <span>{engineDownloading ? '正在安装…' : '一键安装内核'}</span>
                </button>
              </div>
              <p className="ps-muted-text">
                仅在需要「多账号同时走不同节点」时使用，内核只在本机回环端口运行，不会修改你的宿主机 Clash 配置。
              </p>
              {engineDownloading && engineStatus && (
                <progress
                  className="ps-engine-progress"
                  max={100}
                  value={
                    engineStatus.totalBytes && engineStatus.totalBytes > 0
                      ? Math.round((engineStatus.receivedBytes / engineStatus.totalBytes) * 100)
                      : undefined
                  }
                />
              )}
            </section>
          )}

          {/* Auto Physical-NIC TUN Bypass (only shown when host TUN is active) */}
          {tunActive && hostEnv && (
            <section className="dt-group ps-card">
              <div className="ps-card-head">
                <div className="dt-row-info">
                  <span className="dt-row-label">自动绕过本机 Clash TUN（直走物理网卡，防套娃）</span>
                  <span className="dt-row-desc">
                    宿主机 Clash 继续开 TUN 管你日常上网，松松内置分流直接从物理网卡出网，不用改任何 Clash 规则。
                  </span>
                </div>
                <div className="dt-row-control">
                  <select
                    className="dt-select"
                    aria-label="选择出站物理网卡"
                    disabled={!tunBypass.enabled}
                    value={tunBypass.interfaceName ?? ''}
                    onChange={(e) =>
                      void handleToggleTunBypass(tunBypass.enabled, e.target.value || null)
                    }
                  >
                    <option value="">
                      自动选择
                      {hostEnv.recommendedPhysicalInterface
                        ? `（${hostEnv.recommendedPhysicalInterface}）`
                        : ''}
                    </option>
                    {hostEnv.physicalInterfaces.map((nic) => (
                      <option key={nic} value={nic}>
                        {nic}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={tunBypass.enabled}
                    aria-label="自动绕过本机 Clash TUN"
                    className="dt-switch"
                    onClick={() =>
                      void handleToggleTunBypass(!tunBypass.enabled, tunBypass.interfaceName ?? null)
                    }
                  />
                </div>
              </div>

              <details className="ps-details">
                <summary className="ps-details-summary">特殊网络连不上？复制 Clash 放行规则兜底</summary>
                <div className="ps-details-body">
                  <div className="ps-card-head">
                    <span>如同时挂了公司内网 VPN 等环境导致直走网卡失败，可把下面规则粘到宿主机 Clash 覆写最顶部。</span>
                    <button type="button" className="dt-btn" onClick={() => void handleCopyBypass()}>
                      {copiedBypass ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copiedBypass ? '已复制' : '复制放行规则'}</span>
                    </button>
                  </div>
                  <pre className="dt-code">{hostEnv.bypassClashRules}</pre>
                </div>
              </details>
            </section>
          )}

          {/* Step 1: Add Node Source */}
          <section className="dt-group ps-card">
            <div className="ps-card-head">
              <div className="ps-card-head-left">
                <span className="dt-tag">第 1 步</span>
                <span className="ps-card-title">添加节点来源（订阅链接 / 本机 Clash 读取）</span>
              </div>
              <button
                type="button"
                className="dt-btn"
                disabled={scanningClash || catalogBusy !== null}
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
                style={{ width: 150 }}
                value={subName}
                onChange={(e) => setSubName(e.target.value)}
                placeholder="备注名（可选）"
              />
              <input
                type="text"
                className="dt-input dt-input-mono ps-sub-url-input"
                value={subUrl}
                onChange={(e) => setSubUrl(e.target.value)}
                placeholder="粘贴订阅链接（支持 Clash / Mihomo 订阅）"
              />
              <button
                type="button"
                className="dt-btn-primary"
                disabled={catalogBusy !== null || !subUrl.trim() || !tauriLive}
                onClick={() => void handleImportSubscription()}
              >
                <Plus size={13} />
                <span>{catalogBusy === 'import' ? '导入中…' : '导入订阅'}</span>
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
                        {catalogBusy === `clash-${cand.path}` ? '导入中…' : '一键导入'}
                      </button>
                    </div>
                  ))
                ) : (
                  <div className="ps-card-meta">未在默认目录检测到本机 Clash 配置文件，请直接粘贴订阅链接。</div>
                )}
              </div>
            )}

            {catalog.sources.length > 0 ? (
              <div className="ps-source-list">
                {catalog.sources.map((src) => (
                  <div key={src.id} className="ps-source-row">
                    <div className="ps-card-head-left">
                      <strong>{src.name}</strong>
                      <span className="dt-tag">{supportedNodeCount(src)} 个可用节点</span>
                      {src.error && <span className="ps-badge is-warning">需刷新</span>}
                    </div>
                    <div className="ps-btn-row">
                      {src.kind === 'subscription' && (
                        <button
                          type="button"
                          className="dt-btn"
                          disabled={catalogBusy !== null}
                          onClick={() => void handleRefreshSource(src.id)}
                        >
                          <RefreshCw size={12} className={catalogBusy === `refresh-${src.id}` ? 'spin' : undefined} />
                          <span>刷新</span>
                        </button>
                      )}
                      <button
                        type="button"
                        className="dt-btn-ghost"
                        disabled={catalogBusy !== null}
                        onClick={() => void handleRemoveSource(src.id, src.name)}
                      >
                        <Trash2 size={12} />
                        <span>删除</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="ps-card-meta">还没有导入节点来源，导入后即可在下方为每个账号选择不同出口。</div>
            )}
          </section>

          {/* Step 2: Per-Account Route Picker */}
          <section className="dt-group">
            <div className="ps-card-head ps-pad-head">
              <div className="ps-card-head-left">
                <span className="dt-tag">第 2 步</span>
                <span className="ps-card-title">给每个账号选出口</span>
              </div>
              {availablePlatforms.length > 1 && (
                <div className="dt-segmented">
                  <button
                    type="button"
                    className={`dt-seg-btn${platformFilter === 'all' ? ' is-active' : ''}`}
                    onClick={() => setPlatformFilter('all')}
                  >
                    全部
                  </button>
                  {availablePlatforms.map((pid) => (
                    <button
                      key={pid}
                      type="button"
                      className={`dt-seg-btn${platformFilter === pid ? ' is-active' : ''}`}
                      onClick={() => setPlatformFilter(pid)}
                    >
                      {getPlatformLabel(pid, t)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {visibleRows.length > 0 ? (
              visibleRows.map((row) => {
                const key = `${row.platformId}:${row.accountId}`;
                const selectedVal = row.sourceId && row.itemId ? `${row.sourceId}::${row.itemId}` : '';
                const busy = bindingBusyKey === key || bindingBusyKey === `probe:${row.accountId}`;
                const tested = accountIpMap[row.accountId];
                return (
                  <div className="dt-row" key={key}>
                    <div className="dt-row-info">
                      <span className="dt-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {renderPlatformIcon(row.platformId, 14)}
                        <span>{row.label}</span>
                        <span className={`ps-badge ${selectedVal ? 'is-info' : 'is-muted'}`}>
                          {row.currentNodeLabel}
                        </span>
                        {tested && <span className="dt-tag">{tested}</span>}
                      </span>
                      <span className="dt-row-desc">{getPlatformLabel(row.platformId, t)}</span>
                    </div>
                    <div className="dt-row-control">
                      <select
                        className="dt-select ps-route-select"
                        aria-label={`为 ${row.label} 选择出口节点`}
                        disabled={busy || !tauriLive}
                        value={selectedVal}
                        onChange={(e) => void handleBindAccount(row, e.target.value)}
                      >
                        <option value="">跟随本机网络</option>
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
                          disabled={busy}
                          onClick={() => void handleTestCodexAccount(row)}
                        >
                          {bindingBusyKey === `probe:${row.accountId}` ? '测速中…' : '测出口'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="dt-row dt-row-note">
                <span>
                  {tauriLive
                    ? '暂未检测到已导入的 AI 账号，去「账号库」导入后这里就能按账号分流。'
                    : '打开桌面端后即可读取你的账号并按账号分配独立出口。'}
                </span>
              </div>
            )}
          </section>
        </div>
      )}

      {/* 4. Network Leak Diagnostics: Kill Switch, DNS Path & Driverless Process Egress Observation */}
      <section className="dt-group ps-card">
        <div className="ps-card-head">
          <div className="ps-card-head-left">
            <Activity size={15} style={{ color: 'var(--dt-accent)', flexShrink: 0 }} />
            <span className="ps-card-title">网络防漏体检（断网拦截 · DNS 路径 · 进程实时外联）</span>
          </div>
          <div className="ps-btn-row">
            <button
              type="button"
              className="dt-btn"
              disabled={!tauriLive || diagBusy !== null}
              onClick={() => void handleRunKillSwitch()}
            >
              {diagBusy === 'kill' ? '实测中…' : '测断网拦截'}
            </button>
            <button
              type="button"
              className="dt-btn"
              disabled={!tauriLive || diagBusy !== null}
              onClick={() => void handleRunDnsCheck()}
            >
              {diagBusy === 'dns' ? '核验中…' : '查 DNS 路径'}
            </button>
            <button
              type="button"
              className="dt-btn"
              disabled={!tauriLive || diagBusy !== null}
              onClick={() => void handleRunObserve()}
            >
              {diagBusy === 'observe' ? '扫描中…' : '扫描 AI 外联'}
            </button>
            <button
              type="button"
              className="dt-btn-primary"
              disabled={!tauriLive || diagBusy !== null}
              onClick={() => void handleRunAllDiagnostics()}
            >
              {diagBusy === 'all' ? '体检中…' : '一键全检'}
            </button>
          </div>
        </div>

        <div className="ps-net-check-grid">
          <div className="ps-net-check-tile">
            <div className="ps-net-check-head">
              <strong>断网防回退直连</strong>
              <span
                className={`ps-badge ${
                  !killSwitchReport
                    ? 'is-muted'
                    : killSwitchReport.verdict === 'verified_fail_closed'
                      ? 'is-safe'
                      : killSwitchReport.verdict === 'config_warning'
                        ? 'is-warning'
                        : 'is-risk'
                }`}
              >
                {!killSwitchReport
                  ? '未检测'
                  : killSwitchReport.verdict === 'verified_fail_closed'
                    ? '已验证防直连'
                    : killSwitchReport.verdict === 'config_warning'
                      ? '有配置提醒'
                      : '存在风险'}
              </span>
            </div>
            <span className="ps-card-meta">
              {killSwitchReport
                ? killSwitchReport.summary
                : '向已关闭的本地端口发测试请求，确认代理断开时会直接拦住而不是偷偷直连。'}
            </span>
          </div>

          <div className="ps-net-check-tile">
            <div className="ps-net-check-head">
              <strong>DNS 路径核验</strong>
              <span
                className={`ps-badge ${
                  !dnsReport
                    ? 'is-muted'
                    : dnsReport.verdict === 'doh_ready_bypass_tun'
                      ? 'is-safe'
                      : dnsReport.verdict === 'dns_unreachable'
                        ? 'is-risk'
                        : 'is-warning'
                }`}
              >
                {!dnsReport
                  ? '未检测'
                  : dnsReport.verdict === 'doh_ready_bypass_tun'
                    ? '加密 DoH 可用'
                    : dnsReport.verdict === 'host_tun_fake_ip'
                      ? '宿主机 Fake-IP'
                      : dnsReport.verdict === 'system_dns_only'
                        ? '仅系统 DNS'
                        : 'DNS 不可达'}
              </span>
            </div>
            <span className="ps-card-meta">
              {dnsReport
                ? dnsReport.summary
                : '检查是否命中宿主机 Fake-IP（198.18.x.x）以及加密 DoH 是否畅通。'}
            </span>
          </div>

          <div className="ps-net-check-tile">
            <div className="ps-net-check-head">
              <strong>AI 进程实时外联</strong>
              <span
                className={`ps-badge ${
                  !egressObserve
                    ? 'is-muted'
                    : egressObserve.telemetryDomainHits.length > 0
                      ? 'is-risk'
                      : egressObserve.directRemoteCount > 0 && !egressObserve.tunActive
                        ? 'is-warning'
                        : 'is-safe'
                }`}
              >
                {!egressObserve
                  ? '未扫描'
                  : egressObserve.telemetryDomainHits.length > 0
                    ? `遥测命中 ${egressObserve.telemetryDomainHits.length}`
                    : `${egressObserve.totalConnections} 条活跃连接`}
              </span>
            </div>
            <span className="ps-card-meta">
              {egressObserve
                ? egressObserve.summary
                : '无驱动读取 Windows TCP 表（不拆包 TLS），查看 AI 进程是否走本地代理端口。'}
            </span>
          </div>
        </div>

        {egressObserve && egressObserve.telemetryDomainHits.length > 0 && (
          <div className="ps-inline-feedback is-risk" role="status">
            <AlertTriangle size={14} />
            <span>
              在内置分流内存日志中检测到遥测域名命中：{egressObserve.telemetryDomainHits.join('、')}
            </span>
          </div>
        )}

        {egressObserve && egressObserve.connections.length > 0 && (
          <details className="ps-details" open={egressObserve.directRemoteCount > 0 && !egressObserve.tunActive}>
            <summary className="ps-details-summary">
              查看 AI 进程活跃连接明细（{egressObserve.connections.length}）
            </summary>
            <div className="ps-details-body">
              {egressObserve.connections.slice(0, 40).map((conn, idx) => {
                const badge =
                  conn.classification === 'via_local_proxy'
                    ? { label: '走本地代理', tone: 'safe' }
                    : conn.classification === 'local_ipc'
                      ? { label: '本机通信', tone: 'muted' }
                      : egressObserve.tunActive
                        ? { label: 'TUN 接管', tone: 'info' }
                        : { label: '直连远端', tone: 'warning' };
                return (
                  <div key={`${conn.pid}-${conn.remoteAddr}-${conn.remotePort}-${idx}`} className="ps-detail-row">
                    <span>
                      <span className="dt-tag" style={{ marginRight: 6 }}>{conn.client}</span>
                      <code className="dt-row-mono">
                        PID {conn.pid} → {conn.remoteAddr}:{conn.remotePort}
                      </code>
                    </span>
                    <span className={`ps-badge is-${badge.tone}`}>{badge.label}</span>
                  </div>
                );
              })}
              {egressObserve.connections.length > 40 && (
                <div className="ps-card-meta">仅显示前 40 条连接，共 {egressObserve.totalConnections} 条。</div>
              )}
            </div>
          </details>
        )}

        {(killSwitchReport || dnsReport) && (
          <details className="ps-details">
            <summary className="ps-details-summary">查看断网拦截与 DNS 核验细项</summary>
            <div className="ps-details-body">
              {killSwitchReport?.checks.map((item) => (
                <div key={item.id} className="ps-detail-row">
                  <span>
                    <strong>{item.label}</strong>：{item.detail}
                  </span>
                  <span
                    className={`ps-badge ${
                      item.severity === 'ok'
                        ? 'is-safe'
                        : item.severity === 'warning'
                          ? 'is-warning'
                          : 'is-risk'
                    }`}
                  >
                    {item.passed ? '通过' : '注意'}
                  </span>
                </div>
              ))}
              {dnsReport && (
                <div className="ps-detail-row">
                  <span>
                    <strong>DNS 探测详情</strong>：{dnsReport.detail}
                  </span>
                  <span className={`ps-badge ${dnsReport.dohReachable ? 'is-safe' : 'is-warning'}`}>
                    {dnsReport.dohReachable ? `${dnsReport.dohLatencyMs ?? 0}ms` : '未连通'}
                  </span>
                </div>
              )}
            </div>
          </details>
        )}
      </section>

      {/* 5. Collapsible Pure Telemetry Blocklist */}
      <details className="dt-group ps-details">
        <summary className="ps-details-summary ps-details-summary-bar">
          <span>进阶：纯遥测域名屏蔽清单（Clash / Hosts / 域名）</span>
        </summary>
        <div className="ps-details-body">
          <div className="ps-block-head">
            <span className="ps-muted-text">只拦截统计上报域名，不影响正常跟 AI 对话。</span>
            <div className="dt-row-control">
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
  );
}
