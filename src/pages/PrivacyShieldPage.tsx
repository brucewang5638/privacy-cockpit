import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Globe,
  History,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { getPlatformLabel, renderPlatformIcon } from '../utils/platformMeta';
import { useVaultAccounts } from '../services/songsongVaultService';
import { useAgentTreeStore } from '../stores/useAgentTreeStore';
import {
  auditAccountEgressConsistency,
  makeAccountPrivacyKey,
  useAccountPrivacyStore,
} from '../stores/useAccountPrivacyStore';
import { useSelfPrivacyStore } from '../stores/useSelfPrivacyStore';
import {
  CAPABILITY_STATUS_META,
  evaluatePrivacyOverview,
  isSocksProxyUrl,
  platformSupportsSocks5,
  type PrivacyOverviewConclusion,
} from '../services/privacyStatusModel';
import {
  applyChangePlan,
  auditMcpPermissions,
  buildChangePlan,
  checkRunningClientProcesses,
  cleanupBackups,
  getBackupSummary,
  getPrivacyCapabilities,
  inspectHookHealth,
  isTauriRuntime,
  listPrivacyOperations,
  recordClientHookVerification,
  restorePrivacyOperation,
  scanPrivacyAudit,
  testPromptHook,
  uninstallPromptHook,
  verifyFileProtection,
  type BackupRetentionSummary,
  type FileProtectionVerifyReport,
  type HookHealthReport,
  type HookSelfTestResult,
  type McpAuditReport,
  type PlatformCapabilityProfile,
  type PrivacyAuditReport,
  type PrivacyChangePlan,
  type PrivacyOperationRecord,
  type ProcessEgressObserveReport,
} from '../services/privacyShieldService';
import {
  PrivacyOverviewTab,
  type PrivacyTabId,
} from '../components/privacy/PrivacyOverviewTab';
import { PrivacyChangePreview } from '../components/privacy/PrivacyChangePreview';
import { DlpGuardTab } from '../components/privacy/DlpGuardTab';
import { NetworkEgressTab } from '../components/privacy/NetworkEgressTab';
import { PrivacyHistoryTab } from '../components/privacy/PrivacyHistoryTab';
import './PrivacyShieldPage.css';

const PRIVACY_TABS: Array<{ id: PrivacyTabId; label: string; icon: ReactNode }> = [
  { id: 'overview', label: '防护概览', icon: <ShieldCheck size={14} /> },
  { id: 'redact', label: '防泄密规则', icon: <SlidersHorizontal size={14} /> },
  { id: 'network', label: '网络出站', icon: <Globe size={14} /> },
  { id: 'history', label: '操作与恢复', icon: <History size={14} /> },
];

export function PrivacyShieldPage() {
  const { t } = useTranslation();
  const selectedAgent = useAgentTreeStore((s) => s.selectedAgent);
  const selectedAccountId = useAgentTreeStore((s) => s.selectedAccountId);
  const setSelectedAgent = useAgentTreeStore((s) => s.setSelectedAgent);
  const retentionDays = useSelfPrivacyStore((s) => s.retentionDays);

  const privacyProfiles = useAccountPrivacyStore((s) => s.profiles);
  const hydrateEgressFromBackend = useAccountPrivacyStore((s) => s.hydrateFromBackend);

  const vaultAll = useVaultAccounts('all');
  const allAccounts = useMemo(
    () => vaultAll.items.map((a) => ({ platformId: a.platformId, id: a.id, label: a.label })),
    [vaultAll.items],
  );

  const [activeTab, setActiveTab] = useState<PrivacyTabId>('overview');
  const [report, setReport] = useState<PrivacyAuditReport | null>(null);
  const [capabilities, setCapabilities] = useState<PlatformCapabilityProfile[]>([]);
  const [hookHealth, setHookHealth] = useState<HookHealthReport | null>(null);
  const [fileVerify, setFileVerify] = useState<FileProtectionVerifyReport | null>(null);
  const [mcpAudit, setMcpAudit] = useState<McpAuditReport | null>(null);
  const [operations, setOperations] = useState<PrivacyOperationRecord[]>([]);
  const [backupSummary, setBackupSummary] = useState<BackupRetentionSummary | null>(null);
  const [runningClients, setRunningClients] = useState<Awaited<ReturnType<typeof checkRunningClientProcesses>>>([]);
  const [lastObserve, setLastObserve] = useState<ProcessEgressObserveReport | null>(null);
  const [hookTestResult, setHookTestResult] = useState<HookSelfTestResult | null>(null);
  const [workspaceInput, setWorkspaceInput] = useState('');
  const [activeWorkspace, setActiveWorkspace] = useState('');

  // Unified Change Preview step (replaces direct writes!)
  const [pendingPlan, setPendingPlan] = useState<PrivacyChangePlan | null>(null);
  const [planStale, setPlanStale] = useState(false);

  // Support Scope / Boundaries drawer
  const [supportScopeOpen, setSupportScopeOpen] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  const refreshSeqRef = useRef(0);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const showNotice = useCallback((text: string, error = false) => setNotice({ text, error }), []);

  // Listen to sidebar "支持范围" shortcut
  useEffect(() => {
    const onOpen = () => setSupportScopeOpen(true);
    window.addEventListener('privacy-open-support-scope', onOpen);
    return () => window.removeEventListener('privacy-open-support-scope', onOpen);
  }, []);

  // When drilling into a specific account from 账号库, land directly on 网络出站
  useEffect(() => {
    if (selectedAgent !== 'all' && selectedAccountId) {
      setActiveTab('network');
    }
  }, [selectedAccountId, selectedAgent]);

  // Switching scope while a Change Plan is open MUST mark it stale (Acceptance Case 02!)
  useEffect(() => {
    if (pendingPlan && pendingPlan.scope !== selectedAgent) {
      setPlanStale(true);
    }
  }, [pendingPlan, selectedAgent]);

  const refreshAll = useCallback(
    async (explicitWs?: string) => {
      const seq = (refreshSeqRef.current += 1);
      const ws = (explicitWs ?? activeWorkspace).trim() || undefined;
      setLoading(true);
      try {
        const [audit, caps, health, running, ops, bSum] = await Promise.all([
          scanPrivacyAudit(ws),
          getPrivacyCapabilities(),
          inspectHookHealth().catch(() => null),
          checkRunningClientProcesses().catch(() => []),
          listPrivacyOperations().catch(() => []),
          getBackupSummary(retentionDays).catch(() => null),
          hydrateEgressFromBackend(),
        ]);
        if (seq !== refreshSeqRef.current) return;

        setReport(audit);
        setCapabilities(caps);
        setHookHealth(health);
        setRunningClients(running);
        setOperations(ops);
        setBackupSummary(bSum);

        if (audit.backendConnected) {
          const validWs = audit.workspace.workspaceSelected ? audit.workspace.workspacePath : undefined;
          const [verified, mcp] = await Promise.all([
            validWs ? verifyFileProtection(validWs).catch(() => null) : Promise.resolve(null),
            auditMcpPermissions(validWs).catch(() => null),
          ]);
          if (seq !== refreshSeqRef.current) return;
          setFileVerify(verified);
          setMcpAudit(mcp);
        } else {
          setFileVerify(null);
          setMcpAudit(null);
        }
      } catch (err) {
        if (seq === refreshSeqRef.current) {
          showNotice(`检查失败：${String(err)}`, true);
        }
      } finally {
        if (seq === refreshSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [activeWorkspace, hydrateEgressFromBackend, retentionDays, showNotice],
  );

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const egressAudit = useMemo(
    () =>
      auditAccountEgressConsistency(
        privacyProfiles,
        allAccounts.map((a) => ({ key: makeAccountPrivacyKey(a.platformId, a.id), label: a.label })),
      ),
    [allAccounts, privacyProfiles],
  );

  const unsupportedSocksCount = useMemo(
    () =>
      Object.values(privacyProfiles).filter(
        (p) =>
          p.useCustomProxy &&
          p.proxyUrl.trim() &&
          !platformSupportsSocks5(p.platformId) &&
          isSocksProxyUrl(p.proxyUrl),
      ).length,
    [privacyProfiles],
  );

  const latestPartialRestore = useMemo(
    () => operations.find((op) => op.kind === 'restore' && op.status === 'partial_restored') ?? null,
    [operations],
  );

  // Scoped overview evaluation — SINGLE source of truth for topbar pill, banner & 5 rows
  const overviewInput = useMemo(() => {
    const scope = selectedAgent;
    const isCodex = scope === 'codex';
    const isClaude = scope === 'claude_manager';
    const hookSupported = scope === 'all' || isCodex || isClaude;

    const hookInstalled = isCodex
      ? Boolean(hookHealth?.scriptInstalled && hookHealth.codexHookRegistered)
      : isClaude
        ? Boolean(hookHealth?.scriptInstalled && hookHealth.claudeHookRegistered)
        : Boolean(
            hookHealth?.scriptInstalled &&
              (hookHealth.claudeHookRegistered || hookHealth.codexHookRegistered),
          );
    const hookOtherCount = isCodex
      ? (hookHealth?.codexOtherHooksCount ?? 0)
      : isClaude
        ? (hookHealth?.claudeOtherHooksCount ?? 0)
        : (hookHealth?.codexOtherHooksCount ?? 0) + (hookHealth?.claudeOtherHooksCount ?? 0);
    const hookParseError = isCodex
      ? Boolean(hookHealth?.codexParseError)
      : isClaude
        ? Boolean(hookHealth?.claudeParseError)
        : Boolean(hookHealth?.codexParseError || hookHealth?.claudeParseError);
    const hookClientVerified = isCodex
      ? Boolean(hookHealth?.codexClientVerifiedAt && !hookHealth.codexVerificationStale)
      : isClaude
        ? Boolean(hookHealth?.claudeClientVerifiedAt && !hookHealth.claudeVerificationStale)
        : Boolean(
            (!hookHealth?.codexHookRegistered || (hookHealth.codexClientVerifiedAt && !hookHealth.codexVerificationStale)) &&
              (!hookHealth?.claudeHookRegistered || (hookHealth.claudeClientVerifiedAt && !hookHealth.claudeVerificationStale)) &&
              (hookHealth?.codexClientVerifiedAt || hookHealth?.claudeClientVerifiedAt),
          );
    const hookVerificationStale = isCodex
      ? Boolean(hookHealth?.codexVerificationStale)
      : isClaude
        ? Boolean(hookHealth?.claudeVerificationStale)
        : Boolean(hookHealth?.codexVerificationStale || hookHealth?.claudeVerificationStale);

    const visibleTelemetry = (report?.telemetrySwitches ?? []).filter((sw) => {
      if (isCodex) return sw.agent === 'Codex';
      if (isClaude) return sw.agent === 'Claude Code';
      return true;
    });

    const exposedFilesCount =
      fileVerify?.files.filter((f) => f.protectionLevel === 'exposed').length ?? 0;

    return {
      backendConnected: Boolean(report?.backendConnected),
      scanned: Boolean(report?.backendConnected && report.scannedAt > 0),
      selectedAgent: scope,
      hookInstalled,
      hookOtherCount,
      hookParseError,
      hookSelfTestPassed: Boolean(hookTestResult?.blocked),
      hookClientVerified,
      hookVerificationStale,
      hookSupported,
      workspaceSelected: Boolean(report?.workspace.workspaceSelected),
      exposedFilesCount,
      claudeDenyConfigured: Boolean(fileVerify?.claudeDenyConfigured),
      codexIgnorePresent: Boolean(fileVerify?.codexIgnorePresent),
      telemetryTotal: visibleTelemetry.length,
      telemetryHardened: visibleTelemetry.filter((s) => s.hardened).length,
      mcpScanned: Boolean(mcpAudit),
      mcpConfigCount: mcpAudit?.scannedConfigs.length ?? 0,
      mcpUnreadableCount: mcpAudit?.unreadableConfigs?.length ?? 0,
      mcpHighRiskCount: mcpAudit?.highRiskCount ?? 0,
      mcpMediumRiskCount: mcpAudit?.mediumRiskCount ?? 0,
      networkObserved: Boolean(lastObserve),
      networkObservedConnections: lastObserve?.totalConnections ?? 0,
      networkPolicyConflictCount: egressAudit.policyConflictCount,
      networkUnsupportedSocksCount: unsupportedSocksCount,
      hasPartialRestoreConflict: Boolean(latestPartialRestore),
      conflictSummary: latestPartialRestore?.summary,
    };
  }, [
    egressAudit.policyConflictCount,
    fileVerify,
    hookHealth,
    hookTestResult,
    lastObserve,
    latestPartialRestore,
    mcpAudit,
    report,
    selectedAgent,
    unsupportedSocksCount,
  ]);

  const conclusion = useMemo(
    () => evaluatePrivacyOverview(overviewInput),
    [overviewInput],
  );

  const handleRequestPlan = async (actions: string[]) => {
    if (!isTauriRuntime()) {
      showNotice('未连接桌面端，无法生成本机改动预览。', true);
      return;
    }
    setBusyKey('build-plan');
    try {
      const plan = await buildChangePlan({
        scope: selectedAgent,
        actions,
        workspacePath: activeWorkspace || undefined,
        mode: 'standard',
      });
      setPendingPlan(plan);
      setPlanStale(false);
    } catch (err) {
      showNotice(`生成改动预览失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleConfirmApplyPlan = async (selectedTargetIds: string[]) => {
    if (!pendingPlan || planStale) {
      showNotice('预览计划已过期，请重新生成预览后再应用。', true);
      return;
    }
    setBusyKey('apply-plan');
    try {
      const op = await applyChangePlan({
        planId: pendingPlan.planId,
        expectedScope: selectedAgent,
        selectedTargetIds,
        retentionDays,
      });
      setPendingPlan(null);
      setPlanStale(false);
      showNotice(op.summary, op.status === 'failed' || op.status === 'partial_applied');
      await refreshAll();
    } catch (err) {
      showNotice(`应用改动失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestHook = async () => {
    if (!isTauriRuntime()) {
      showNotice('未连接桌面端，无法运行本地脚本演练。', true);
      return;
    }
    setBusyKey('test-hook');
    try {
      const [secretRes, cleanRes] = await Promise.all([
        testPromptHook('OPENAI_API_KEY=sk-SYNTHETIC0000000000TESTONLY9999', 'standard'),
        testPromptHook('请帮我解释一段冒泡排序代码', 'standard'),
      ]);
      setHookTestResult(secretRes);
      const okBoth = secretRes.blocked && !cleanRes.blocked;
      showNotice(
        okBoth
          ? '正反演练通过：合成密钥被本地脚本拦截，普通输入正常放行（仍需在客户端实测）。'
          : `演练结果：合成密钥${secretRes.blocked ? '已拦截' : '未拦截'}，普通输入${cleanRes.blocked ? '被误拦' : '已放行'}。`,
        !okBoth,
      );
    } catch (err) {
      showNotice(`演练失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRecordClientVerified = async (client: 'codex' | 'claude_manager') => {
    setBusyKey(`verify-${client}`);
    try {
      await recordClientHookVerification(client, '用户已在对应客户端用合成样例确认拦截效果');
      showNotice(`已记录 ${client === 'codex' ? 'Codex' : 'Claude Code'} 的客户端验证结果。`);
      await refreshAll();
    } catch (err) {
      showNotice(`记录验证失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleUninstallHook = async (client: 'codex' | 'claude_manager') => {
    setBusyKey(`uninstall-${client}`);
    try {
      const removed = await uninstallPromptHook(client);
      showNotice(
        removed
          ? `已仅移除松松在 ${client === 'codex' ? 'Codex' : 'Claude Code'} 中的检查条目，原有其他检查均保留。`
          : '未发现可移除的松松检查条目。',
      );
      await refreshAll();
    } catch (err) {
      showNotice(`卸载失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRestoreOperation = async (
    opId: string,
    targetIds?: string[],
    forceOverwrite = false,
  ) => {
    setBusyKey(`restore-${opId}`);
    try {
      const res = await restorePrivacyOperation({ opId, targetIds, forceOverwrite });
      showNotice(res.summary, res.status === 'partial_restored' || res.status === 'failed');
      await refreshAll();
    } catch (err) {
      showNotice(`恢复失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleCleanupBackups = async (expiredOnly: boolean) => {
    setBusyKey('cleanup-backups');
    try {
      const count = await cleanupBackups(expiredOnly);
      showNotice(`已清理 ${count} 份过期备份。`);
      await refreshAll();
    } catch (err) {
      showNotice(`清理备份失败：${String(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleApplyWorkspace = () => {
    const trimmed = workspaceInput.trim();
    setActiveWorkspace(trimmed);
    void refreshAll(trimmed);
  };

  const handlePrimaryOverviewAction = (action: PrivacyOverviewConclusion['primaryAction']) => {
    if (action === 'connect_info') {
      setSupportScopeOpen(true);
    } else if (action === 'open_history') {
      setActiveTab('history');
    } else if (action === 'preview_fixes') {
      void handleRequestPlan(['hooks', 'telemetry', ...(activeWorkspace ? ['file_deny'] : [])]);
    } else {
      void refreshAll();
    }
  };

  // W3C ARIA Tabs keyboard navigation (ArrowLeft / ArrowRight / Home / End)
  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % PRIVACY_TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + PRIVACY_TABS.length) % PRIVACY_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = PRIVACY_TABS.length - 1;
    if (nextIdx !== null) {
      e.preventDefault();
      setActiveTab(PRIVACY_TABS[nextIdx].id);
      setPendingPlan(null);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  const scopeTitle =
    selectedAgent === 'all'
      ? '全局默认'
      : getPlatformLabel(selectedAgent, t);

  return (
    <div className="dt-page">
      <header className="dt-toolbar">
        <div className="dt-toolbar-left">
          {selectedAgent !== 'all' && (
            <button
              type="button"
              className="dt-btn dt-btn-icon"
              title="返回全局默认"
              aria-label="返回全局默认"
              onClick={() => setSelectedAgent('all')}
            >
              <ArrowLeft size={14} />
            </button>
          )}
          {selectedAgent !== 'all' && renderPlatformIcon(selectedAgent, 16)}
          <h1 className="dt-toolbar-title">隐私防护</h1>
          <span className="ps-scope-sep" aria-hidden="true">|</span>
          <span className="ps-scope-label">{scopeTitle}</span>
          <span className={`ps-badge is-${conclusion.pillTone}`}>{conclusion.pillLabel}</span>
        </div>

        <div className="dt-toolbar-right">
          <button
            type="button"
            className="dt-btn"
            disabled={loading || busyKey !== null}
            onClick={() => void refreshAll()}
          >
            <RefreshCw size={13} className={loading ? 'spin' : undefined} />
            <span>重新检查</span>
          </button>
        </div>
      </header>

      {/* W3C ARIA Underline Tablist */}
      <nav className="ps-tablist" role="tablist" aria-label="隐私防护模块">
        {PRIVACY_TABS.map((tab, idx) => {
          const active = activeTab === tab.id && !pendingPlan;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                tabRefs.current[idx] = el;
              }}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              className={`ps-tab-btn${active ? ' is-active' : ''}`}
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              onClick={() => {
                setPendingPlan(null);
                setActiveTab(tab.id);
              }}
            >
              <span className="ps-tab-icon">{tab.icon}</span>
              <span>{tab.label}</span>
            </button>
          );
        })}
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

        {/* Unified Change Preview step overlays current tab cleanly (PDF Page 4) */}
        {pendingPlan ? (
          <PrivacyChangePreview
            plan={pendingPlan}
            stale={planStale}
            applying={busyKey === 'apply-plan'}
            onCancel={() => {
              setPendingPlan(null);
              setPlanStale(false);
            }}
            onRegenerate={() => void handleRequestPlan(pendingPlan.requestedActions)}
            onConfirmApply={(ids) => void handleConfirmApplyPlan(ids)}
          />
        ) : activeTab === 'overview' ? (
          <PrivacyOverviewTab
            selectedAgent={selectedAgent}
            conclusion={conclusion}
            overviewInput={overviewInput}
            report={report}
            hookHealth={hookHealth}
            fileVerify={fileVerify}
            mcpAudit={mcpAudit}
            hookTestResult={hookTestResult}
            workspaceInput={workspaceInput}
            busyKey={busyKey}
            onWorkspaceInputChange={setWorkspaceInput}
            onApplyWorkspacePath={handleApplyWorkspace}
            onPrimaryAction={handlePrimaryOverviewAction}
            onRescan={() => void refreshAll()}
            onRequestPlan={(actions) => void handleRequestPlan(actions)}
            onTestHook={() => void handleTestHook()}
            onRecordClientVerified={(client) => void handleRecordClientVerified(client)}
            onUninstallHook={(client) => void handleUninstallHook(client)}
            onOpenTab={setActiveTab}
            onOpenSupportScope={() => setSupportScopeOpen(true)}
          />
        ) : activeTab === 'redact' ? (
          <DlpGuardTab
            hookHealth={hookHealth}
            hookTestResult={hookTestResult}
            busyKey={busyKey}
            onRequestHookPlan={() => void handleRequestPlan(['hooks'])}
            onTestHook={() => void handleTestHook()}
            onNotice={showNotice}
          />
        ) : activeTab === 'network' ? (
          <NetworkEgressTab
            selectedAgent={selectedAgent}
            runningClients={runningClients}
            onObserveUpdated={setLastObserve}
            onNotice={showNotice}
          />
        ) : (
          <PrivacyHistoryTab
            backendConnected={Boolean(report?.backendConnected)}
            operations={operations}
            backupSummary={backupSummary}
            busyKey={busyKey}
            onRestoreOperation={(opId, targetIds, force) =>
              void handleRestoreOperation(opId, targetIds, force)
            }
            onCleanupBackups={(expiredOnly) => void handleCleanupBackups(expiredOnly)}
            onCheckNow={() => {
              setActiveTab('overview');
              void refreshAll();
            }}
          />
        )}
      </main>

      {/* Support Scope & Honest Boundaries Drawer Modal */}
      {supportScopeOpen && (
        <div
          className="ss-palette-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="支持范围与能力边界"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSupportScopeOpen(false);
          }}
        >
          <div className="dt-group ps-scope-modal">
            <div className="ps-card-head ps-pad-head">
              <span className="ps-card-title">支持范围与能力边界</span>
              <button
                type="button"
                className="dt-btn-ghost dt-btn-icon"
                aria-label="关闭"
                onClick={() => setSupportScopeOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="ps-scope-modal-body">
              <div className="ps-detail-card">
                <strong>运行环境说明</strong>
                <p className="ps-muted-text">
                  {report?.backendConnected
                    ? '已连接 Tauri 桌面后端，可执行本地只读检查、预览合并写入与逐文件恢复。'
                    : '当前为纯浏览器预览模式，未连接桌面端后端。请启动松松桌面应用以读取本机配置并执行防护。'}
                </p>
              </div>

              <div className="ps-detail-card">
                <strong>安全红线与设备标识</strong>
                <p className="ps-muted-text">
                  永不修改 Windows 注册表 <code>MachineGuid</code> 或物理网卡 MAC，也不再提供模拟设备标识写入/自动轮换。如需完全独立的操作系统环境，请自行使用 Windows Sandbox 或虚拟机。
                </p>
                {report?.backendConnected && report.localIds.length > 0 && (
                  <div className="ps-file-list">
                    {report.localIds.map((item) => (
                      <div key={item.id} className="ps-file-row">
                        <span className="ps-card-meta">{item.agent} · {item.label}</span>
                        <code className="dt-row-mono">{item.maskedValue || '存在'}</code>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="ps-detail-card">
                <strong>各平台支持程度（不代表本机已通过）</strong>
                {capabilities.map((pf) => (
                  <div key={pf.platformId} className="ps-cap-block">
                    <div className="ps-cap-head">
                      <strong>{pf.displayName}</strong>
                      <span className="dt-row-mono">{pf.configPath}</span>
                    </div>
                    <div className="ps-cap-items">
                      {pf.capabilities.map((cap) => {
                        const meta = CAPABILITY_STATUS_META[cap.status];
                        return (
                          <div key={cap.key} className="ps-cap-row">
                            <span className="ps-cap-label">{cap.label}</span>
                            <span className="ps-cap-detail">{cap.detail}</span>
                            <span className={`ps-badge is-${meta.tone}`}>{meta.label}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
