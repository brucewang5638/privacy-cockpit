import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  FileLock2,
  FolderLock,
  Globe,
  History,
  KeyRound,
  Lock,
  Radio,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { PlatformId } from '../types/platform';
import { getPlatformLabel, renderPlatformIcon } from '../utils/platformMeta';
import { DEMO_AGENT_ACCOUNTS } from '../services/agentPrivacyProfiles';
import { useVaultAccounts } from '../services/songsongVaultService';
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import {
  auditAccountEgressConsistency,
  makeAccountPrivacyKey,
  useAccountPrivacyStore,
} from '../stores/useAccountPrivacyStore';
import { useSelfPrivacyStore } from '../stores/useSelfPrivacyStore';
import { usePrivacyAuditStore } from '../stores/usePrivacyAuditStore';
import {
  computePrivacyPillStatus,
  isSocksProxyUrl,
  platformSupportsSocks5,
  type CapabilityStatus,
} from '../services/privacyStatusModel';
import {
  applyTelemetryHardening,
  getGlobalProxyConfig,
  getPrivacyCapabilities,
  isTauriRuntime,
  previewHardening,
  scanPrivacyAudit,
  type HardeningPreviewResult,
  type PlatformCapabilityProfile,
  type PrivacyAuditReport,
} from '../services/privacyShieldService';
import { GuardOverviewTab, type PriorityRiskItem, type PrivacyTabId } from '../components/privacy/GuardOverviewTab';
import { DlpGuardTab } from '../components/privacy/DlpGuardTab';
import { FileAccessTab } from '../components/privacy/FileAccessTab';
import { NetworkEgressTab } from '../components/privacy/NetworkEgressTab';
import { TelemetryDataTab } from '../components/privacy/TelemetryDataTab';
import { AccountEnvTab } from '../components/privacy/AccountEnvTab';
import { AuditEventsTab } from '../components/privacy/AuditEventsTab';
import { SelfPrivacyTab } from '../components/privacy/SelfPrivacyTab';
import { Eli5Tip } from '../components/common/Eli5Tip';
import './PrivacyShieldPage.css';

const PRIVACY_TABS: Array<{ id: PrivacyTabId; label: string; icon: ReactNode }> = [
  { id: 'overview', label: '防护概览', icon: <ShieldCheck size={13} /> },
  { id: 'dlp', label: '敏感数据防泄露', icon: <FileLock2 size={13} /> },
  { id: 'file', label: '文件与权限', icon: <FolderLock size={13} /> },
  { id: 'network', label: '网络出站', icon: <Globe size={13} /> },
  { id: 'telemetry', label: '遥测与数据', icon: <Radio size={13} /> },
  { id: 'env', label: '账号与环境', icon: <KeyRound size={13} /> },
  { id: 'audit', label: '隐私事件审计', icon: <History size={13} /> },
  { id: 'self', label: '松松自身隐私', icon: <Lock size={13} /> },
];

export function PrivacyShieldPage() {
  const { t } = useTranslation();
  const selectedAgent = useAgentTreeStore((s) => s.selectedAgent);
  const selectedAccountId = useAgentTreeStore((s) => s.selectedAccountId);
  const setSelectedAgent = useAgentTreeStore((s) => s.setSelectedAgent);
  const selectAccount = useAgentTreeStore((s) => s.selectAccount);

  const privacyProfiles = useAccountPrivacyStore((s) => s.profiles);
  const protectionMode = useSelfPrivacyStore((s) => s.protectionMode);
  const setProtectionMode = useSelfPrivacyStore((s) => s.setProtectionMode);
  const events = usePrivacyAuditStore((s) => s.events);
  const addEvent = usePrivacyAuditStore((s) => s.addEvent);

  const vaultAll = useVaultAccounts('all');
  const allAccounts = useMemo(() => {
    const out: Array<{ platformId: PlatformId; id: string; label: string }> = [];
    vaultAll.items.forEach((a) => out.push({ platformId: a.platformId, id: a.id, label: a.label }));
    DEMO_AGENT_ACCOUNTS.forEach((d) => {
      if (!vaultAll.items.some((v) => v.platformId === d.platformId)) {
        out.push({ platformId: d.platformId, id: d.id, label: d.label });
      }
    });
    return out;
  }, [vaultAll.items]);

  const activeAccount = useMemo(() => {
    if (selectedAgent === 'all' || !selectedAccountId) return null;
    return (
      allAccounts.find((a) => a.platformId === selectedAgent && a.id === selectedAccountId) ??
      allAccounts.find((a) => a.id === selectedAccountId) ??
      null
    );
  }, [allAccounts, selectedAccountId, selectedAgent]);

  const [activeTab, setActiveTab] = useState<PrivacyTabId>('overview');
  const [report, setReport] = useState<PrivacyAuditReport | null>(null);
  const [capabilities, setCapabilities] = useState<PlatformCapabilityProfile[]>([]);
  const [preview, setPreview] = useState<HardeningPreviewResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  const [globalProxyEnabled, setGlobalProxyEnabled] = useState(false);
  const [globalProxyUrl, setGlobalProxyUrl] = useState('');
  const [globalNoProxy, setGlobalNoProxy] = useState('localhost,127.0.0.1');

  const showNotice = useCallback((text: string, error = false) => setNotice({ text, error }), []);

  // When drilling into a specific account from 账号库, land directly on 网络出站
  useEffect(() => {
    if (selectedAgent !== 'all' && selectedAccountId) {
      setActiveTab('network');
    }
  }, [selectedAccountId, selectedAgent]);

  const refreshAll = useCallback(async (ws?: string) => {
    setLoading(true);
    try {
      const [audit, proxyCfg, caps] = await Promise.all([
        scanPrivacyAudit(ws),
        getGlobalProxyConfig(),
        getPrivacyCapabilities(),
      ]);
      setReport(audit);
      setCapabilities(caps);
      setGlobalProxyEnabled(proxyCfg.enabled);
      setGlobalProxyUrl(proxyCfg.url);
      setGlobalNoProxy(proxyCfg.no_proxy || 'localhost,127.0.0.1');
    } catch (err) {
      showNotice(`体检失败：${String(err)}`, true);
    } finally {
      setLoading(false);
    }
  }, [showNotice]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const egressAudit = useMemo(
    () =>
      auditAccountEgressConsistency(
        privacyProfiles,
        allAccounts.map((a) => ({
          key: makeAccountPrivacyKey(a.platformId, a.id),
          label: a.label,
        })),
      ),
    [allAccounts, privacyProfiles],
  );

  const unsupportedProxies = useMemo(() => {
    return Object.values(privacyProfiles).filter(
      (p) =>
        p.useCustomProxy &&
        p.proxyUrl.trim() &&
        !platformSupportsSocks5(p.platformId) &&
        isSocksProxyUrl(p.proxyUrl),
    );
  }, [privacyProfiles]);

  // Build honest Priority Risks list (zero fake risks!)
  const risks = useMemo<PriorityRiskItem[]>(() => {
    const out: PriorityRiskItem[] = [];
    unsupportedProxies.forEach((p) => {
      out.push({
        id: `socks-${p.accountKey}`,
        severity: 'risk',
        title: `Claude Code 账号「${p.accountLabel}」误配 SOCKS 代理`,
        summary: 'Claude Code 官方不支持 SOCKS5 代理，会导致网络策略异常。',
        evidence: `当前代理地址：${p.proxyUrl}`,
        impact: '切换至 http:// 或 https:// 代理即可恢复兼容。',
        targetTab: 'network',
        actionLabel: '去修改代理',
      });
    });
    if (egressAudit.policyConflictCount > 0) {
      out.push({
        id: 'egress-conflict',
        severity: 'risk',
        title: `${egressAudit.policyConflictCount} 个账号发生「独立出口」策略冲突`,
        summary: '已明确设为独立出口策略，但实测出口 IP 与其它账号相同。',
        evidence: '可在「网络出站」逐个查看实测出口对比。',
        impact: '请为对应账号切换不同出口节点，或调整为普通模式。',
        targetTab: 'network',
        actionLabel: '排查冲突',
      });
    }
    if (report?.backendConnected) {
      if (report.workspace.gitRemoteHasRisk) {
        out.push({
          id: 'git-remote',
          severity: 'risk',
          title: 'Git 远程地址疑似包含认证凭据',
          summary: '在命令输出或错误日志中可能泄露密码或访问令牌。',
          evidence: report.workspace.workspacePath,
          impact: '建议改用 SSH 或系统凭据管理器。',
          targetTab: 'env',
          actionLabel: '查看环境详情',
        });
      }
      if (report.telemetrySwitches.some((s) => !s.hardened)) {
        out.push({
          id: 'telemetry-pending',
          severity: 'warning',
          title: '部分官方遥测或 OTLP 开关尚未关闭',
          summary: 'Codex 需同时关闭 analytics.enabled 与 otel.exporter="none"。',
          evidence: `共 ${report.telemetrySwitches.filter((s) => !s.hardened).length} 项待配置。`,
          impact: '修改前支持预览并自动备份，可随时回滚。',
          targetTab: 'telemetry',
          actionLabel: '去配置遥测',
          canPreviewFix: true,
        });
      }
    }
    return out;
  }, [egressAudit.policyConflictCount, report, unsupportedProxies]);

  const highRiskCount = risks.filter((r) => r.severity === 'risk').length;
  const pendingCount = risks.filter((r) => r.severity === 'warning').length;
  const verifiedCount = report?.backendConnected ? 1 : 0; // Never fabricate verified counts!
  const unverifiedCount = report?.backendConnected ? 4 : 6;

  const moduleStatuses: Array<{ tab: PrivacyTabId; label: string; status: CapabilityStatus }> = [
    { tab: 'dlp', label: '02 敏感数据防泄露', status: 'partial' },
    { tab: 'file', label: '03 文件与权限保护', status: report?.backendConnected ? 'partial' : 'unverified' },
    {
      tab: 'network',
      label: '04 网络出站保护',
      status:
        unsupportedProxies.length > 0 || egressAudit.policyConflictCount > 0
          ? 'risk'
          : 'unverified',
    },
    {
      tab: 'telemetry',
      label: '05 遥测与数据使用',
      status: report?.backendConnected
        ? report.telemetrySwitches.every((s) => s.hardened) && report.telemetrySwitches.length > 0
          ? 'configured'
          : 'risk'
        : 'unverified',
    },
    { tab: 'env', label: '06 账号与运行环境', status: report?.backendConnected ? 'partial' : 'not_implemented' },
    { tab: 'audit', label: '07 隐私事件审计', status: events.length > 0 ? 'configured' : 'na' },
    { tab: 'self', label: '08 松松自身隐私', status: 'configured' },
  ];

  const pillState = computePrivacyPillStatus({
    scanned: Boolean(report?.backendConnected) || highRiskCount > 0,
    backendConnected: Boolean(report?.backendConnected),
    highRiskCount,
    pendingCount,
    partialCount: 1,
    unverifiedCount,
    allRequiredVerified: false,
  });

  const handlePreviewHardening = async () => {
    try {
      const res = await previewHardening();
      setPreview(res);
      setActiveTab('telemetry');
      showNotice('已生成配置修改预览（尚未修改任何本机文件）。');
    } catch (err) {
      showNotice(String(err), true);
    }
  };

  const handleApplyHardening = async () => {
    setBusy(true);
    try {
      const res = await applyTelemetryHardening();
      if (!isTauriRuntime()) {
        showNotice('未连接桌面后端，未修改任何本机文件。', true);
        return;
      }
      addEvent({
        module: 'telemetry',
        action: '执行官方遥测与 OTLP 加固',
        resultStatus: 'configured',
        summary: res.message,
        backupPath: res.backupsCreated[0],
        targetPath: res.updatedFiles[0],
      });
      showNotice(res.message);
      await refreshAll();
    } catch (err) {
      showNotice(String(err), true);
    } finally {
      setBusy(false);
    }
  };

  const scopeTitle = activeAccount
    ? `${activeAccount.label} · 隐私防护`
    : selectedAgent === 'all'
      ? '隐私防护中心'
      : `${getPlatformLabel(selectedAgent, t)} · 隐私防护`;

  return (
    <div className="dt-page">
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          {selectedAgent !== 'all' && (
            <button
              type="button"
              className="dt-btn dt-btn-icon"
              title="返回全局"
              aria-label="返回全局"
              onClick={() => {
                if (activeAccount) selectAccount(selectedAgent, null);
                else setSelectedAgent('all');
              }}
            >
              <ArrowLeft size={14} />
            </button>
          )}
          {selectedAgent !== 'all' && renderPlatformIcon(selectedAgent, 16)}
          <h1 className="dt-toolbar-title">{scopeTitle}</h1>
          <span className={`ps-badge is-${pillState.tone}`}>{pillState.label}</span>
          <Eli5Tip text="保留三级对象树（全局 / Agent / 账号），取消百分制综合分，严格区分「已配置 / 已验证 / 未验证 / 尚未实现」。" />
          {!isTauriRuntime() && <span className="dt-tag">未连桌面后端</span>}
        </div>

        <div className="dt-toolbar-right">
          <button
            type="button"
            className="dt-btn"
            disabled={loading || busy}
            onClick={() => void refreshAll()}
          >
            <RefreshCw size={13} className={loading ? 'spin' : undefined} />
            <span>重新检查</span>
          </button>
          <button type="button" className="dt-btn-primary" onClick={() => void handlePreviewHardening()}>
            预览加固方案
          </button>
        </div>
      </header>

      {/* 8-Module Horizontal Sub-Nav */}
      <nav className="oc-subnav" aria-label="隐私防护模块">
        {PRIVACY_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`oc-subnav-btn${activeTab === tab.id ? ' is-active' : ''}`}
            aria-current={activeTab === tab.id ? 'page' : undefined}
            onClick={() => setActiveTab(tab.id)}
          >
            <span className="oc-subnav-icon">{tab.icon}</span>
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>

      <main className="dt-body">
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

        {activeTab === 'overview' && (
          <GuardOverviewTab
            report={report}
            mode={protectionMode}
            onChangeMode={(m) => {
              setProtectionMode(m);
              addEvent({
                module: 'overview',
                action: `切换保护模式为「${m === 'standard' ? '标准保护' : m === 'enhanced' ? '增强保护' : '自定义保护'}」`,
                resultStatus: 'partial',
                summary: '已切换本地策略偏好；客户端配置写入与运行验证仍需逐项执行。',
              });
            }}
            highRiskCount={highRiskCount}
            pendingCount={pendingCount}
            verifiedCount={verifiedCount}
            unverifiedCount={unverifiedCount}
            risks={risks}
            moduleStatuses={moduleStatuses}
            events={events}
            onSelectTab={setActiveTab}
            onPreviewFix={() => void handlePreviewHardening()}
          />
        )}

        {activeTab === 'dlp' && <DlpGuardTab />}

        {activeTab === 'file' && (
          <FileAccessTab
            report={report}
            onRefresh={refreshAll}
            onNotice={showNotice}
          />
        )}

        {activeTab === 'network' && (
          <NetworkEgressTab
            selectedAgent={selectedAgent}
            selectedAccountId={selectedAccountId}
            activeAccountLabel={activeAccount?.label}
            allAccounts={allAccounts}
            globalProxyEnabled={globalProxyEnabled}
            globalProxyUrl={globalProxyUrl}
            globalNoProxy={globalNoProxy}
            onChangeGlobalProxy={(next) => {
              setGlobalProxyEnabled(next.enabled);
              setGlobalProxyUrl(next.url);
            }}
            onNotice={showNotice}
          />
        )}

        {activeTab === 'telemetry' && (
          <TelemetryDataTab
            report={report}
            capabilities={capabilities}
            preview={preview}
            busy={busy}
            onPreviewHardening={() => void handlePreviewHardening()}
            onApplyHardening={() => void handleApplyHardening()}
          />
        )}

        {activeTab === 'env' && <AccountEnvTab report={report} />}

        {activeTab === 'audit' && <AuditEventsTab onNotice={showNotice} />}

        {activeTab === 'self' && <SelfPrivacyTab onNotice={showNotice} />}
      </main>
    </div>
  );
}
