import { displayError } from '../utils/displayError';
import { DesktopTabs } from '../components/DesktopTabs';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowLeft,
  Fingerprint,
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
import { useAgentTreeStore } from '../stores/shell/useAgentTreeStore';
import { useSelfPrivacyStore } from '../stores/privacy/useSelfPrivacyStore';
import { usePrivacyOverview, usePrivacyOverviewStore } from '../stores/privacy/usePrivacyOverviewStore';
import { CAPABILITY_STATUS_META, evaluateDualSelfTest, type PrivacyOverviewConclusion } from '../services/privacyStatusModel';
import {
  applyChangePlan,
  buildChangePlan,
  checkRunningClientProcesses,
  createCleanWorkspace,
  getBackupSummary,
  getPrivacyCapabilities,
  isTauriRuntime,
  listAccountFingerprints,
  recordClientHookVerification,
  testPromptHook,
  type BackupRetentionSummary,
  type DlpPolicyConfig,
  type FingerprintProfileView,
  type PlatformCapabilityProfile,
  type PrivacyChangePlan,
} from '../services/privacyShieldService';
import {
  PrivacyOverviewTab,
  type PrivacyTabId,
  type ScenarioId,
} from '../components/privacy/PrivacyOverviewTab';
import type { FingerprintLoadState } from '../services/vault/vaultAccountPrivacySummary';
import { PrivacyChangePreview } from '../components/privacy/PrivacyChangePreview';
import { DlpGuardTab } from '../components/privacy/DlpGuardTab';
import { NetworkEgressTab } from '../components/privacy/NetworkEgressTab';
import { DeviceFingerprintTab } from '../components/privacy/DeviceFingerprintTab';
import { PreSendTextChecker } from '../components/privacy/PreSendTextChecker';
import { LeakRemediationModal } from '../components/privacy/LeakRemediationModal';
import { SelfDataSummaryModal } from '../components/privacy/SelfDataSummaryModal';
import './PrivacyShieldPage.css';

const PRIVACY_TABS: Array<{ id: PrivacyTabId; label: string; icon: ReactNode }> = [
  { id: 'overview', label: '防护概览', icon: <ShieldCheck size={14} /> },
  { id: 'redact', label: '发送内容', icon: <SlidersHorizontal size={14} /> },
  { id: 'network', label: '网络连接', icon: <Globe size={14} /> },
  { id: 'fingerprint', label: '设备编号', icon: <Fingerprint size={14} /> },
];

function openRecovery() {
  sessionStorage.setItem('songsong.settings.recovery', '1');
  window.dispatchEvent(new CustomEvent('songsong-navigate', { detail: { page: 'settings' } }));
}

export function PrivacyShieldPage() {
  const { t } = useTranslation();
  const selectedAgent = useAgentTreeStore((s) => s.selectedAgent);
  const selectedAccountId = useAgentTreeStore((s) => s.selectedAccountId);
  const setSelectedAgent = useAgentTreeStore((s) => s.setSelectedAgent);
  const retentionDays = useSelfPrivacyStore((s) => s.retentionDays);
  const dlpCategoryActions = useSelfPrivacyStore((s) => s.dlpCategoryActions);
  const vaultAll = useVaultAccounts('all');
  const {
    report, hookHealth, fileVerify, mcpAudit, lastObserve, setLastObserve,
    hookTestEval, setHookTestEval, hookTestResult, setHookTestResult, activeWorkspace,
    refresh: refreshOverview, overviewInput, privacy: { conclusion },
  } = usePrivacyOverview(vaultAll.items);
  const [activeTab, setActiveTab] = useState<PrivacyTabId>('overview');
  const [capabilities, setCapabilities] = useState<PlatformCapabilityProfile[]>([]);
  const [backupSummary, setBackupSummary] = useState<BackupRetentionSummary | null>(null);
  const [fingerprints, setFingerprints] = useState<FingerprintProfileView[]>([]);
  const [fpLoadState, setFpLoadState] = useState<FingerprintLoadState>({ status: 'idle' });
  const fpCountRef = useRef(0);
  useEffect(() => {
    fpCountRef.current = fingerprints.length;
  }, [fingerprints.length]);
  const [runningClients, setRunningClients] = useState<Awaited<ReturnType<typeof checkRunningClientProcesses>>>([]);
  const [workspaceInput, setWorkspaceInput] = useState(activeWorkspace);

  // Unified Change Preview step (replaces direct writes!)
  const [pendingPlan, setPendingPlan] = useState<PrivacyChangePlan | null>(null);
  const [planStale, setPlanStale] = useState(false);

  // Isolated visual-review demo bundle (ONLY populated on ?privacyVisualDemo=1)
  const [visualDemoBanner, setVisualDemoBanner] = useState<string | null>(null);
  const [demoPolicy, setDemoPolicy] = useState<DlpPolicyConfig | null>(null);
  const [demoPlan, setDemoPlan] = useState<PrivacyChangePlan | null>(null);
  const [demoAccounts, setDemoAccounts] = useState<Array<{ platformId: import('../types/platform').PlatformId; accountId: string; label: string; egressLabel: string }>>([]);

  // Support Scope / Boundaries drawer + ELI5 quick-action modals
  const [supportScopeOpen, setSupportScopeOpen] = useState(false);
  const [textCheckerOpen, setTextCheckerOpen] = useState(false);
  const [leakRemediationOpen, setLeakRemediationOpen] = useState(false);
  const [selfDataOpen, setSelfDataOpen] = useState(false);
  const [requestedScenario, setRequestedScenario] = useState<ScenarioId | null>(null);

  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    text: string;
    error?: boolean;
    restoreOpId?: string;
  } | null>(null);

  const refreshSeqRef = useRef(0);
  const showNotice = useCallback(
    (text: string, error = false, restoreOpId?: string) =>
      setNotice({ text, error, restoreOpId }),
    [],
  );

  // Listen to sidebar "支持范围" shortcut
  useEffect(() => {
    const onOpen = () => setSupportScopeOpen(true);
    window.addEventListener('privacy-open-support-scope', onOpen);
    return () => window.removeEventListener('privacy-open-support-scope', onOpen);
  }, []);

  // When drilling into a specific account from 账号中心, honor requested tab ('network' or 'fingerprint')
  useEffect(() => {
    if (selectedAgent === 'all' || !selectedAccountId) return;
    try {
      const requestedTab = sessionStorage.getItem('songsong.privacy_open_tab');
      if (requestedTab === 'fingerprint' || requestedTab === 'network') {
        sessionStorage.removeItem('songsong.privacy_open_tab');
        setActiveTab(requestedTab);
        return;
      }
    } catch {}
    setActiveTab('network');
  }, [selectedAccountId, selectedAgent]);

  // Switching scope, account, or workspace while a Change Plan is open MUST mark it stale (Acceptance Case 02!)
  useEffect(() => {
    if (!pendingPlan) return;
    const scopeMismatch = pendingPlan.scope !== selectedAgent;
    const accountMismatch =
      (pendingPlan.accountId ?? null) !== (selectedAccountId ?? null) &&
      (pendingPlan.accountId != null || selectedAccountId != null);
    const wsMismatch = (pendingPlan.workspacePath ?? '') !== (activeWorkspace.trim() || '');
    if (scopeMismatch || accountMismatch || wsMismatch) {
      setPlanStale(true);
    }
  }, [activeWorkspace, pendingPlan, selectedAccountId, selectedAgent]);

  const refreshAll = useCallback(
    async (explicitWs?: string) => {
      const seq = (refreshSeqRef.current += 1);
      const isDemoUrl =
        typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search).get('privacyVisualDemo') === '1';
      if (isDemoUrl && !isTauriRuntime()) {
        const mod = await import('../dev/privacyVisualDemoFixtures');
        const bundle = mod.buildPrivacyVisualDemoBundle();
        if (seq !== refreshSeqRef.current) return;
        setVisualDemoBanner(mod.VISUAL_DEMO_BANNER_TEXT);
        setCapabilities(await getPrivacyCapabilities());
        setBackupSummary(bundle.backupSummary);
        // 演示数据仅在显式开启的浏览器演示模式中提供。
        usePrivacyOverviewStore.setState({
          report: bundle.report, hookHealth: bundle.hookHealth, fileVerify: bundle.fileVerify,
          mcpAudit: bundle.mcpAudit, operations: bundle.operations, lastObserve: bundle.observeReport,
          hookTestResult: bundle.hookTestResult, activeWorkspace: bundle.report.workspace.workspacePath,
          hookTestEval: {
            status: 'passed', passed: true, label: '仅本地自测通过',
            detail: '演示中，测试密码被拦下，普通消息正常通过。',
          },
        });
        setDemoPolicy(bundle.dlpPolicy);
        setDemoPlan(bundle.changePlan);
        setDemoAccounts(bundle.demoAccounts);
        setFingerprints(bundle.demoFingerprints);
        setFpLoadState({ status: 'ready' });
        setWorkspaceInput(bundle.report.workspace.workspacePath);
        setLoading(false);
        return;
      }

      setLoading(true);
      try {
        const [caps, running, bSum, fpRes] = await Promise.all([
          getPrivacyCapabilities(),
          checkRunningClientProcesses().catch(() => []),
          getBackupSummary(retentionDays).catch(() => null),
          listAccountFingerprints().then(
            (data) => ({ ok: true as const, data }),
            (err) => ({ ok: false as const, error: displayError(err) }),
          ),
          refreshOverview(explicitWs),
        ]);
        if (seq !== refreshSeqRef.current) return;
        setCapabilities(caps);
        setRunningClients(running);
        setBackupSummary(bSum);
        if (fpRes.ok) {
          fpCountRef.current = fpRes.data.length;
          setFingerprints(fpRes.data);
          setFpLoadState({ status: 'ready' });
        } else {
          setFpLoadState({
            status: fpCountRef.current > 0 ? 'stale' : 'error',
            error: fpRes.error,
          });
        }
      } catch (err) {
        if (seq === refreshSeqRef.current) showNotice(`检查失败：${displayError(err)}`, true);
      } finally {
        if (seq === refreshSeqRef.current) setLoading(false);
      }
    },
    [refreshOverview, retentionDays, showNotice],
  );

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const handleRequestPlan = useCallback(
    async (actions: string[]) => {
      if (demoPlan && !isTauriRuntime()) {
        setPendingPlan(demoPlan);
        setPlanStale(false);
        return;
      }
      if (!isTauriRuntime()) {
        showNotice('请在桌面应用中预览改动。', true);
        return;
      }
      setBusyKey('build-plan');
      try {
        const plan = await buildChangePlan({
          scope: selectedAgent,
          actions,
          workspacePath: activeWorkspace || undefined,
          mode: 'standard',
          accountId: selectedAccountId ?? undefined,
        });
        setPendingPlan(plan);
        setPlanStale(false);
      } catch (err) {
        showNotice(`生成改动预览失败：${displayError(err)}`, true);
      } finally {
        setBusyKey(null);
      }
    },
    [activeWorkspace, demoPlan, selectedAccountId, selectedAgent, showNotice],
  );

  // Consume one-shot tab or preview intent coming from Workbench Home
  useEffect(() => {
    try {
      const requestedTab = sessionStorage.getItem('songsong.privacy_open_tab');
      if (
        requestedTab === 'overview' ||
        requestedTab === 'redact' ||
        requestedTab === 'network' ||
        requestedTab === 'fingerprint' ||
        requestedTab === 'history'
      ) {
        sessionStorage.removeItem('songsong.privacy_open_tab');
        if (requestedTab === 'history') openRecovery();
        else setActiveTab(requestedTab);
      }
      if (sessionStorage.getItem('songsong.privacy_open_preview') === '1') {
        sessionStorage.removeItem('songsong.privacy_open_preview');
        void handleRequestPlan(['hooks', 'telemetry', ...(activeWorkspace ? ['file_deny'] : [])]);
      }
    } catch {}
    const onTabRequest = (event: Event) => {
      const tab = (event as CustomEvent<{ tab?: string }>).detail?.tab;
      if (tab === 'redact' || tab === 'network' || tab === 'fingerprint' || tab === 'overview') {
        setActiveTab(tab);
      }
    };
    window.addEventListener('songsong:privacy:set-tab', onTabRequest);
    return () => window.removeEventListener('songsong:privacy:set-tab', onTabRequest);
  }, [activeWorkspace, handleRequestPlan]);

  const handleConfirmApplyPlan = async (selectedTargetIds: string[]) => {
    if (!pendingPlan || planStale) {
      showNotice('预览已过期，请重新预览再确认。', true);
      return;
    }
    if (!isTauriRuntime() && visualDemoBanner) {
      showNotice('这里只演示步骤，不会改动文件。');
      setPendingPlan(null);
      return;
    }
    setBusyKey('apply-plan');
    try {
      const op = await applyChangePlan({
        planId: pendingPlan.planId,
        expectedScope: selectedAgent,
        selectedTargetIds,
        retentionDays,
        expectedAccountId: selectedAccountId ?? undefined,
        expectedWorkspacePath: activeWorkspace.trim() || undefined,
      });
      setPendingPlan(null);
      setPlanStale(false);
      showNotice(
        op.summary,
        op.status === 'failed' || op.status === 'partial_applied',
        op.opId && op.status !== 'failed' ? op.opId : undefined,
      );
      await refreshAll();
    } catch (err) {
      showNotice(`应用改动失败：${displayError(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestHook = async () => {
    if (!isTauriRuntime()) {
      showNotice('请在桌面应用中运行自测。', true);
      return;
    }
    setBusyKey('test-hook');
    // Clear previous pass state immediately so a failing/restarted run never shows stale pass!
    setHookTestResult(null);
    setHookTestEval(null);
    try {
      const [secretRes, cleanRes] = await Promise.all([
        testPromptHook('OPENAI_API_KEY=sk-SYNTHETIC0000000000TESTONLY9999', 'standard'),
        testPromptHook('请帮我解释一段冒泡排序代码', 'standard'),
      ]);
      const apiRuleRaw = dlpCategoryActions?.api_key_jwt ?? 'block';
      const apiRule: 'block' | 'warn' | 'off' =
        apiRuleRaw === 'off' ? 'off' : apiRuleRaw === 'warn' ? 'warn' : 'block';
      const evaluated = evaluateDualSelfTest(secretRes, cleanRes, apiRule);
      setHookTestResult(secretRes);
      setHookTestEval(evaluated);
      showNotice(`${evaluated.label}：${evaluated.detail}`, !evaluated.passed);
    } catch (err) {
      setHookTestEval({
        status: 'error',
        passed: false,
        label: '演练执行失败',
        detail: displayError(err),
      });
      showNotice(`演练失败：${displayError(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleRecordClientVerified = async (client: 'codex' | 'claude_manager') => {
    setBusyKey(`verify-${client}`);
    try {
      await recordClientHookVerification(client, '用户手动标记已在客户端完成合成样例验证');
      showNotice(`已记录你在 ${client === 'codex' ? 'Codex' : 'Claude Code'} 中手动确认的结果。`);
      await refreshAll();
    } catch (err) {
      showNotice(`记录验证失败：${displayError(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleUninstallHook = async (client: 'codex' | 'claude_manager') => {
    // Route hook uninstall strictly through the unified Change Plan (with backup & restore)!
    if (!isTauriRuntime()) {
      showNotice('请在桌面应用中预览移除操作。', true);
      return;
    }
    setBusyKey(`uninstall-${client}`);
    try {
      const plan = await buildChangePlan({
        scope: client,
        actions: ['uninstall_hooks'],
        workspacePath: activeWorkspace || undefined,
        mode: 'standard',
        accountId: selectedAccountId ?? undefined,
      });
      setPendingPlan(plan);
      setPlanStale(false);
    } catch (err) {
      showNotice(`生成卸载预览失败：${displayError(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handleApplyWorkspace = () => {
    const trimmed = workspaceInput.trim();
    void refreshAll(trimmed);
  };

  const handleCreateCleanWorkspace = async (projectName: string) => {
    if (!isTauriRuntime()) {
      showNotice('请在桌面应用中创建干净项目目录。', true);
      return;
    }
    setBusyKey('clean-ws');
    try {
      const res = await createCleanWorkspace(projectName);
      setWorkspaceInput(res.path);
      showNotice(`已创建不含用户名的目录：${res.path}，并已切换为当前检查项目。`);
      await refreshAll(res.path);
    } catch (err) {
      showNotice(`创建干净目录失败：${displayError(err)}`, true);
    } finally {
      setBusyKey(null);
    }
  };

  const handlePrimaryOverviewAction = (action: PrivacyOverviewConclusion['primaryAction']) => {
    if (action === 'connect_info') {
      setSupportScopeOpen(true);
    } else if (action === 'open_history') {
      openRecovery();
    } else if (action === 'open_network') {
      setActiveTab('network');
    } else if (action === 'preview_fixes') {
      void handleRequestPlan(['hooks', 'telemetry', ...(activeWorkspace ? ['file_deny'] : [])]);
    } else {
      void refreshAll();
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
          <span className="dt-toolbar-sep" aria-hidden="true" />
          <span className="ps-scope-label">{scopeTitle}</span>
          <span className={`ps-badge is-${conclusion.pillTone}`}>{conclusion.pillLabel}</span>
        </div>

        <div className="dt-toolbar-right">
          <button type="button" className="dt-btn ps-recovery-link" onClick={openRecovery}>
            <History size={13} aria-hidden="true" />
            <span>操作记录与恢复</span>
          </button>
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

      <DesktopTabs<PrivacyTabId>
        label="隐私防护"
        tabs={PRIVACY_TABS}
        value={activeTab}
        previewing={Boolean(pendingPlan)}
        onChange={(id) => {
          setPendingPlan(null);
          setActiveTab(id);
        }}
      />

      <main className="dt-body">
        {visualDemoBanner && (
          <div className="ps-inline-feedback is-warning" role="note" style={{ marginBottom: 10 }}>
            <span>
              <strong>{visualDemoBanner}</strong>
            </span>
            {demoPlan && !pendingPlan && (
              <button
                type="button"
                className="dt-btn"
                style={{ marginLeft: 'auto' }}
                onClick={() => {
                  setPendingPlan(demoPlan);
                  setPlanStale(false);
                }}
              >
                查看改动预览示例
              </button>
            )}
          </div>
        )}
        {notice && (
          <div className={`dt-notice${notice.error ? ' is-error' : ''}`} role="status">
            <span>{notice.text}</span>
            <div className="ps-btn-row" style={{ marginLeft: 'auto' }}>
              {notice.restoreOpId && (
                <button type="button" className="dt-btn" onClick={openRecovery}>查看记录与恢复选项</button>
              )}
              <button
                type="button"
                className="dt-btn-ghost dt-btn-icon"
                onClick={() => setNotice(null)}
                aria-label="关闭提示"
              >
                <X size={13} />
              </button>
            </div>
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
            fingerprints={fingerprints}
            lastObserve={lastObserve}
            hookTestResult={hookTestResult}
            hookTestEval={hookTestEval}
            workspaceInput={workspaceInput}
            busyKey={busyKey}
            onWorkspaceInputChange={setWorkspaceInput}
            onApplyWorkspacePath={handleApplyWorkspace}
            onCreateCleanWorkspace={handleCreateCleanWorkspace}
            onPrimaryAction={handlePrimaryOverviewAction}
            onRescan={() => void refreshAll()}
            onRequestPlan={(actions) => void handleRequestPlan(actions)}
            onTestHook={() => void handleTestHook()}
            onRecordClientVerified={(client) => void handleRecordClientVerified(client)}
            onUninstallHook={(client) => void handleUninstallHook(client)}
            onOpenTab={setActiveTab}
            onOpenSupportScope={() => setSupportScopeOpen(true)}
            onOpenTextChecker={() => setTextCheckerOpen(true)}
            onOpenLeakRemediation={() => setLeakRemediationOpen(true)}
            onOpenSelfData={() => setSelfDataOpen(true)}
            externalSelectedScenario={requestedScenario}
            onExternalScenarioHandled={() => setRequestedScenario(null)}
          />
        ) : activeTab === 'redact' ? (
          <DlpGuardTab
            hookHealth={hookHealth}
            hookTestResult={hookTestResult}
            hookTestEval={hookTestEval}
            demoPolicy={demoPolicy}
            busyKey={busyKey}
            onRequestHookPlan={() => void handleRequestPlan(['hooks'])}
            onTestHook={() => void handleTestHook()}
            onPolicySaved={() => {
              setHookTestResult(null);
              setHookTestEval(null);
              void refreshAll();
            }}
            onNotice={showNotice}
          />
        ) : activeTab === 'network' ? (
          <NetworkEgressTab
            selectedAgent={selectedAgent}
            runningClients={runningClients}
            demoObserveReport={visualDemoBanner ? lastObserve : null}
            demoBackendConnected={Boolean(visualDemoBanner)}
            demoAccounts={visualDemoBanner ? demoAccounts : undefined}
            onObserveUpdated={setLastObserve}
            onNotice={showNotice}
          />
        ) : (
          <DeviceFingerprintTab
            selectedAgent={selectedAgent}
            report={report}
            fingerprints={fingerprints}
            fingerprintLoadState={fpLoadState}
            accounts={vaultAll.items}
            highlightAccountId={selectedAccountId}
            onFingerprintsUpdated={async () => {
              await refreshAll();
            }}
            onNotice={showNotice}
          />
        )}
      </main>

      {/* Support Scope & Honest Boundaries Drawer Modal */}
      {supportScopeOpen && (
        <div
          className="dt-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="支持的功能"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setSupportScopeOpen(false);
          }}
        >
          <div className="dt-modal is-lg ps-scope-modal">
            <div className="dt-modal-head">
              <h2 className="dt-modal-title">支持的功能</h2>
              <button
                type="button"
                className="dt-btn-ghost dt-btn-icon"
                aria-label="关闭"
                onClick={() => setSupportScopeOpen(false)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="dt-modal-body ps-scope-modal-body">
              <div className="ps-detail-card">
                <strong>运行环境说明</strong>
                <p className="ps-muted-text">
                  {report?.backendConnected
                    ? '检查只会读取文件。修改前可预览，修改后可逐个恢复。'
                    : '这里只能预览。请打开桌面应用，检查或修改本机设置。'}
                </p>
              </div>

              <div className="ps-detail-card">
                <strong>哪些内容不会改动</strong>
                <p className="ps-muted-text">
                  松松不会改动 Windows 设备编号（<code>MachineGuid</code>）或网卡地址（MAC）。如需隔离系统，可用 Windows 沙盒或虚拟机。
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
                <strong>平台支持的功能（本机还需检查）</strong>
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

      {/* Quick Action Modal: In-memory Paste Text Checker */}
      {textCheckerOpen && (
        <div
          className="dt-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="检查一段文字"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setTextCheckerOpen(false);
          }}
        >
          <div style={{ width: 'min(720px, 92vw)', maxHeight: '84vh', overflowY: 'auto' }}>
            <PreSendTextChecker
              actions={dlpCategoryActions}
              onOpenPrivacyRules={() => {
                setTextCheckerOpen(false);
                setActiveTab('redact');
              }}
              onClose={() => setTextCheckerOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Quick Action Modal: Leak Remediation Wizard ("怀疑刚才误发了？") */}
      <LeakRemediationModal
        open={leakRemediationOpen}
        onClose={() => setLeakRemediationOpen(false)}
        onOpenTextChecker={() => setTextCheckerOpen(true)}
        onOpenScenario={(scenario) => {
          setActiveTab('overview');
          setRequestedScenario(scenario);
        }}
        onOpenTab={setActiveTab}
      />

      {/* Quick Action Modal: Self Data Transparency ("松松看了什么") */}
      <SelfDataSummaryModal
        open={selfDataOpen}
        backupSummary={backupSummary}
        onClose={() => setSelfDataOpen(false)}
        onOpenSettings={() => {
          window.dispatchEvent(new CustomEvent('songsong-navigate', { detail: { page: 'settings' } }));
        }}
      />
    </div>
  );
}
