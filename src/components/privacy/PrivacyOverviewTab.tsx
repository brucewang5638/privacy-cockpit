import { useSelfPrivacyStore } from '../../stores/privacy/useSelfPrivacyStore';
import { useAgentTreeStore } from '../../stores/shell/useAgentTreeStore';
import type { PlatformId } from '../../types/platform';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Eye,
  Fingerprint,
  FolderLock,
  Globe,
  LifeBuoy,
  MailWarning,
  PlugZap,
  RefreshCw,
  ScanText,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  DualSelfTestEvaluation,
  EvaluatePrivacyOverviewInput,
  OverviewRowTone,
  PrivacyOverviewConclusion,
  PrivacyOverviewRowState,
} from '../../services/privacyStatusModel';
import type {
  FileProtectionVerifyReport,
  FingerprintProfileView,
  HookHealthReport,
  HookSelfTestResult,
  McpAuditReport,
  PrivacyAuditReport,
  ProcessEgressObserveReport,
} from '../../services/privacyShieldService';

export type PrivacyTabId = 'overview' | 'redact' | 'network' | 'fingerprint';
export type ScenarioId = 'send' | 'files' | 'mcp' | 'telemetry' | 'network' | 'fingerprint';

interface PrivacyOverviewTabProps {
  selectedAgent: string;
  conclusion: PrivacyOverviewConclusion;
  overviewInput: EvaluatePrivacyOverviewInput;
  report: PrivacyAuditReport | null;
  hookHealth: HookHealthReport | null;
  fileVerify: FileProtectionVerifyReport | null;
  mcpAudit: McpAuditReport | null;
  fingerprints?: FingerprintProfileView[];
  lastObserve?: ProcessEgressObserveReport | null;
  hookTestResult: HookSelfTestResult | null;
  hookTestEval?: DualSelfTestEvaluation | null;
  workspaceInput: string;
  busyKey: string | null;
  onWorkspaceInputChange: (val: string) => void;
  onApplyWorkspacePath: () => void;
  onCreateCleanWorkspace?: (projectName: string) => Promise<void>;
  onPrimaryAction: (action: PrivacyOverviewConclusion['primaryAction']) => void;
  onRescan: () => void;
  onRequestPlan: (actions: string[]) => void;
  onTestHook: () => void;
  onRecordClientVerified: (client: 'codex' | 'claude_manager') => void;
  onUninstallHook: (client: 'codex' | 'claude_manager') => void;
  onOpenTab: (tab: PrivacyTabId) => void;
  onOpenSupportScope: () => void;
  onOpenTextChecker?: () => void;
  onOpenLeakRemediation?: () => void;
  onOpenSelfData?: () => void;
  externalSelectedScenario?: ScenarioId | null;
  onExternalScenarioHandled?: () => void;
}

interface ScenarioCardView {
  id: ScenarioId;
  title: string;
  question: string;
  evidence: string;
  statusLabel: string;
  tone: OverviewRowTone;
  actionLabel: string;
  icon: React.ReactNode;
}

export function PrivacyOverviewTab({
  selectedAgent,
  conclusion,
  report,
  hookHealth,
  fileVerify,
  mcpAudit,
  fingerprints = [],
  lastObserve = null,
  hookTestResult,
  hookTestEval,
  workspaceInput,
  busyKey,
  onWorkspaceInputChange,
  onApplyWorkspacePath,
  onCreateCleanWorkspace,
  onPrimaryAction,
  onRescan,
  onRequestPlan,
  onTestHook,
  onRecordClientVerified,
  onUninstallHook,
  onOpenTab,
  onOpenSupportScope,
  onOpenTextChecker,
  onOpenLeakRemediation,
  onOpenSelfData,
  externalSelectedScenario,
  onExternalScenarioHandled,
}: PrivacyOverviewTabProps) {
  const [selectedScenario, setSelectedScenario] = useState<ScenarioId | null>(null);
  const drawer = useRef<HTMLElement>(null);
  const previousTrigger = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (selectedScenario) {
      drawer.current?.focus({ preventScroll: true });
      drawer.current?.scrollIntoView({ block: 'nearest' });
    } else {
      previousTrigger.current?.focus();
      previousTrigger.current = null;
    }
  }, [selectedScenario]);
  const [cleanProjectName, setCleanProjectName] = useState('safe-proj');

  useEffect(() => {
    if (!externalSelectedScenario) return;
    setSelectedScenario(externalSelectedScenario);
    onExternalScenarioHandled?.();
  }, [externalSelectedScenario, onExternalScenarioHandled]);
  const backendConnected = Boolean(report?.backendConnected);
  const isBusy = busyKey !== null;

  const isCodexScope = selectedAgent === 'codex';
  const isClaudeScope = selectedAgent === 'claude_manager';
  const showCodex = selectedAgent === 'all' || isCodexScope;
  const showClaude = selectedAgent === 'all' || isClaudeScope;

  const visibleTelemetrySwitches = (report?.telemetrySwitches ?? []).filter((sw) => {
    if (isCodexScope) return sw.agent === 'Codex';
    if (isClaudeScope) return sw.agent === 'Claude Code';
    if (selectedAgent !== 'all') return false;
    return true;
  });

  const rowMap = useMemo(() => {
    const map = new Map<PrivacyOverviewRowState['id'], PrivacyOverviewRowState>();
    for (const r of conclusion.rows) {
      map.set(r.id, r);
    }
    return map;
  }, [conclusion.rows]);

  const scopedFingerprints = useMemo(() => {
    if (selectedAgent === 'all') return fingerprints;
    return fingerprints.filter((fp) => fp.platformId === selectedAgent);
  }, [fingerprints, selectedAgent]);

  const appliedFpCount = useMemo(
    () => scopedFingerprints.filter((fp) => fp.appliedTargets.length > 0).length,
    [scopedFingerprints],
  );

  const autoDevice = useSelfPrivacyStore((state) => state.syncFingerprintOnAccountSwitch);
  const setTreeAgent = useAgentTreeStore((state) => state.setSelectedAgent);

  const openMcpInExtensions = (clientName?: string) => {
    const raw = (clientName ?? '').toLowerCase();
    const mapped: PlatformId | 'all' = raw.includes('claude')
      ? 'claude_manager'
      : raw.includes('codex')
        ? 'codex'
        : raw.includes('cursor')
          ? 'cursor'
          : raw.includes('windsurf')
            ? 'windsurf'
            : raw.includes('antigravity')
              ? 'antigravity'
              : raw.includes('copilot')
                ? 'github-copilot'
                : raw.includes('kiro')
                  ? 'kiro'
                  : raw.includes('trae')
                    ? 'trae'
                    : raw.includes('gemini')
                      ? 'gemini_desktop'
                      : 'all';
    setTreeAgent(mapped);
    window.dispatchEvent(new CustomEvent('songsong-navigate', { detail: { page: 'extensions-hub' } }));
  };
  const details = useMemo<ScenarioCardView[]>(() => {
    const hookRow = rowMap.get('prompt_hook');
    const fileRow = rowMap.get('file_access');
    const mcpRow = rowMap.get('mcp');
    const telRow = rowMap.get('telemetry');
    const netRow = rowMap.get('network');

    const fpStatus: { statusLabel: string; tone: OverviewRowTone; evidence: string } = !backendConnected
      ? {
          statusLabel: '未知',
          tone: 'muted',
          evidence: '未连接桌面端，无法读取软件设备编号。',
        }
      : {
          statusLabel: autoDevice ? '自动切换已开' : '自动切换已关',
          tone: autoDevice ? 'info' : 'muted',
          evidence: autoDevice
            ? '切换支持的账号时自动换编号。已为 ' + appliedFpCount + ' 个账号写入过。'
            : appliedFpCount > 0 ? '已停止自动切换。先前写入的编号仍保留。'
              : '可开启自动切换，让每个账号使用固定的软件编号。',
        };

    const telemetryEvidence = report?.workspace.exposesUsernameInPath
      ? `路径含本机用户名。${telRow?.evidence ?? '待检查可选上报开关。'}`
      : telRow?.evidence ?? '待检查可选上报与导出开关。';

    return [
      {
        id: 'send',
        title: '发送内容',
        question: '发报错时，密码会被拦住吗？',
        evidence: hookRow?.evidence ?? '待检查发送前拦截状态。',
        statusLabel: hookRow?.statusLabel ?? '未验证',
        tone: hookRow?.tone ?? 'muted',
        actionLabel: '查看与处理',
        icon: <MailWarning size={16} aria-hidden="true" />,
      },
      {
        id: 'files',
        title: '敏感文件访问',
        question: 'AI 能看项目里的密钥文件吗？',
        evidence: fileRow?.evidence ?? '待检查项目敏感文件与读取拒绝规则。',
        statusLabel: fileRow?.statusLabel ?? '未验证',
        tone: fileRow?.tone ?? 'muted',
        actionLabel: '查看范围',
        icon: <FolderLock size={16} aria-hidden="true" />,
      },
      {
        id: 'mcp',
        title: '插件权限审计',
        question: '安装的 MCP 插件权限过宽吗？',
        evidence: mcpRow?.evidence ?? '待只读核查 MCP 插件配置与权限。',
        statusLabel: mcpRow?.statusLabel ?? '未检查',
        tone: mcpRow?.tone ?? 'muted',
        actionLabel: '查看权限',
        icon: <PlugZap size={16} aria-hidden="true" />,
      },
      {
        id: 'telemetry',
        title: '数据上报',
        question: '除了对话，还会上报什么？',
        evidence: telemetryEvidence,
        statusLabel: telRow?.statusLabel ?? '未验证',
        tone: telRow?.tone ?? 'muted',
        actionLabel: '查看开关',
        icon: <Activity size={16} aria-hidden="true" />,
      },
      {
        id: 'network',
        title: '网络连接',
        question: 'AI 走的是哪条线路？',
        evidence: netRow?.evidence ?? '待检查本机连接线索与出口配置。',
        statusLabel: netRow?.statusLabel ?? '未验证',
        tone: netRow?.tone ?? 'muted',
        actionLabel: '查看线路',
        icon: <Globe size={16} aria-hidden="true" />,
      },
      {
        id: 'fingerprint',
        title: '设备编号',
        question: '不同账号共用同一套软件编号吗？',
        evidence: fpStatus.evidence,
        statusLabel: fpStatus.statusLabel,
        tone: fpStatus.tone,
        actionLabel: '管理编号',
        icon: <Fingerprint size={16} aria-hidden="true" />,
      },
    ];
  }, [autoDevice, appliedFpCount, backendConnected, report?.workspace.exposesUsernameInPath, rowMap]);

  const activeCard = details.find((c) => c.id === selectedScenario);
  // 合并入口时保留两项独立证据，任一项未知都不能让整张卡显示安全。
  const scenarioCards = details.filter((card) => card.id !== 'mcp' && card.id !== 'fingerprint').map((card) => {
    if (card.id !== 'files') return card;
    const plugin = details.find((detail) => detail.id === 'mcp')!;
    const priority = { risk: 4, warning: 3, muted: 2, info: 1, safe: 0 };
    const first = priority[plugin.tone] > priority[card.tone] ? plugin : card;
    return {
      ...card,
      title: '文件与插件',
      question: 'AI 和插件能读取哪些文件？',
      statusLabel: first.statusLabel,
      tone: first.tone,
      evidence: `文件 · ${card.statusLabel}　插件 · ${plugin.statusLabel}。${first.evidence}`,
      id: first.id,
    };
  });

  const handlePrimaryClick = () => {
    if (conclusion.primaryAction === 'verify_hook') {
      setSelectedScenario('send');
    } else if (conclusion.primaryAction === 'review_mcp') {
      setSelectedScenario('mcp');
    } else {
      onPrimaryAction(conclusion.primaryAction);
    }
  };

  return (
    <div className="ps-stack">
      {/* 1. Layer 1 Dynamic Priority Hero Banner + Icon + Single Primary CTA */}
      <section
        className={`dt-group ps-hero${
          conclusion.pillTone === 'risk'
            ? ' is-risk'
            : conclusion.pillTone === 'warning'
              ? ' is-warn'
              : ''
        }`}
        aria-label="现在有什么值得我注意"
      >
        <div className={`ps-hero-icon is-${conclusion.pillTone}`} aria-hidden="true">
          {conclusion.pillTone === 'risk' || conclusion.pillTone === 'warning' ? (
            <ShieldAlert size={20} />
          ) : (
            <ShieldCheck size={20} />
          )}
        </div>
        <div className="ps-hero-copy">
          <h2 className="ps-hero-title">{conclusion.headline}</h2>
          <p className="ps-hero-desc">{conclusion.detail}</p>
        </div>
        <button
          type="button"
          className="dt-btn-primary"
          disabled={isBusy}
          onClick={handlePrimaryClick}
        >
          <span>{conclusion.primaryLabel}</span>
          <ArrowRight size={13} aria-hidden="true" />
        </button>
      </section>

      {/* Meta strip */}
      <div className="ps-overview-meta-bar">
        <span className="ps-card-meta">
          {report?.workspace.workspaceSelected
            ? `项目：${report.workspace.workspacePath}`
            : '未选择项目'}
          {report?.backendConnected && report.scannedAt > 0
            ? ` · 上次检查 ${new Date(report.scannedAt * 1000).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' })}`
            : ''}
        </span>
      </div>

      {/* 小窗口用详情页，宽窗口用右侧抽屉。 */}
      <div className={`ps-scenario-layout${activeCard ? ' has-selection' : ''}`}>
        <div className="ps-scenario-grid" role="group" aria-label="隐私检查">
          {scenarioCards.map((card) => {
            const id = card.id === 'mcp' ? 'files' : card.id;
            const isSelected = activeCard?.id === id || (id === 'files' && activeCard?.id === 'mcp');
            const iconTintClass = id === 'telemetry' ? 'is-identity' : `is-${id}`;
            return (
              <button
                key={id}
                type="button"
                className={`dt-group ps-scenario-card${isSelected ? ' is-selected' : ''}`}
                aria-expanded={Boolean(isSelected)}
                onClick={(event) => {
                  previousTrigger.current = event.currentTarget;
                  setSelectedScenario(isSelected ? null : card.id);
                }}
              >
                <div className="ps-scenario-card-top">
                  <span className={`ps-scenario-icon ${iconTintClass}`} aria-hidden="true">
                    {card.icon}
                  </span>
                  <span className="ps-scenario-card-title">{card.title}</span>
                  <span className={`ps-status-dot-label is-${card.tone}`}>
                    <span className="ps-status-dot" aria-hidden="true" />
                    <span>{card.statusLabel}</span>
                    <ChevronRight size={13} aria-hidden="true" />
                  </span>
                </div>
                <div className="ps-scenario-question">{card.question}</div>
                <div className="ps-scenario-evidence">{card.evidence}</div>
              </button>
            );
          })}
        </div>

        {activeCard && (
          <aside
            ref={drawer}
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setSelectedScenario(null);
            }}
            className="dt-group ps-scenario-drawer" aria-label={`${activeCard.title}详情`}>
            <div className="ps-drawer-head">
              <button
                type="button"
                className="dt-btn-ghost ps-drawer-back"
                onClick={() => setSelectedScenario(null)}
              >
                <ArrowLeft size={13} aria-hidden="true" />
                <span>返回防护概览</span>
              </button>
              <div className="ps-drawer-title-group">
                <span className="ps-scenario-icon" aria-hidden="true">
                  {activeCard.icon}
                </span>
                <div>
                  <div className="ps-drawer-title">{activeCard.title}</div>
                  <div className="ps-drawer-question">{activeCard.question}</div>
                </div>
              </div>
              <button
                type="button"
                className="dt-btn-ghost dt-btn-icon ps-drawer-close"
                aria-label="关闭详情抽屉"
                onClick={() => setSelectedScenario(null)}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>

            <div className="ps-drawer-body">
              {(activeCard.id === 'files' || activeCard.id === 'mcp') && (
                <div className="ps-btn-row" role="group" aria-label="文件与插件">
                  {details.filter(({ id }) => id === 'files' || id === 'mcp').map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={activeCard.id === item.id ? 'dt-btn-primary' : 'dt-btn'}
                      data-detail={item.id}
                      aria-pressed={activeCard.id === item.id}
                      onClick={() => setSelectedScenario(item.id)}
                    >
                      {item.id === 'files' ? '项目文件' : '插件权限'} · {item.statusLabel}
                    </button>
                  ))}
                </div>
              )}
              {activeCard.id === 'send' && (
                <>
                  <div className="ps-btn-row">
                    <button
                      type="button"
                      className="dt-btn-primary"
                      onClick={() => onOpenTab('redact')}
                    >
                      检查文字和规则
                    </button>
                    <button
                      type="button"
                      className="dt-btn"
                      onClick={() => (onOpenTextChecker ? onOpenTextChecker() : onOpenTab('redact'))}
                    >
                      检查一段文字
                    </button>
                  </div>
                  {!backendConnected ? (
                    <p className="ps-muted-text">
                      粘贴要发送的文字，检查是否含密码。要自动检查，请打开桌面应用。
                    </p>
                  ) : (
                    <>
                      {showCodex && (
                        <div className="ps-detail-card">
                          <div className="ps-card-head">
                            <strong>Codex · ~/.codex/hooks.json</strong>
                            <span
                              className={`ps-badge ${
                                hookHealth?.codexParseError
                                  ? 'is-warning'
                                  : hookHealth?.codexClientVerifiedAt && !hookHealth.codexVerificationStale
                                    ? 'is-safe'
                                    : hookHealth?.codexHookRegistered
                                      ? 'is-warning'
                                      : 'is-muted'
                              }`}
                            >
                              {hookHealth?.codexParseError
                                ? '格式异常'
                                : hookHealth?.codexClientVerifiedAt && !hookHealth.codexVerificationStale
                                  ? '用户已确认'
                                  : hookHealth?.codexHookRegistered
                                    ? '待客户端确认'
                                    : '未登记'}
                            </span>
                          </div>
                          <p className="ps-muted-text">
                            保留已有用户检查：<strong>{hookHealth?.codexOtherHooksCount ?? 0}</strong> 条。
                            {hookHealth?.codexHookRegistered
                              ? ' 在 Codex 中运行 /hooks，检查并信任规则。再分别发送一条假密钥和一条普通消息，确认只拦下假密钥。'
                              : ' 修改前可预览，已有检查会保留。'}
                          </p>
                          <div className="ps-btn-row">
                            <button
                              type="button"
                              className="dt-btn"
                              disabled={isBusy}
                              onClick={() => onRequestPlan(['hooks'])}
                            >
                              {hookHealth?.codexHookRegistered ? '预览更新检查' : '预览安装检查'}
                            </button>
                            {hookHealth?.codexHookRegistered && (
                              <>
                                <button
                                  type="button"
                                  className="dt-btn-primary"
                                  disabled={isBusy}
                                  onClick={() => onRecordClientVerified('codex')}
                                >
                                  我已在 Codex 中测试通过
                                </button>
                                <button
                                  type="button"
                                  className="dt-btn-ghost"
                                  disabled={isBusy}
                                  onClick={() => onUninstallHook('codex')}
                                >
                                  <Trash2 size={12} />
                                  <span>仅卸载松松检查</span>
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      )}

                      {showClaude && (
                        <div className="ps-detail-card">
                          <div className="ps-card-head">
                            <strong>Claude Code · ~/.claude/settings.json</strong>
                            <span
                              className={`ps-badge ${
                                hookHealth?.claudeParseError
                                  ? 'is-warning'
                                  : hookHealth?.claudeClientVerifiedAt && !hookHealth.claudeVerificationStale
                                    ? 'is-safe'
                                    : hookHealth?.claudeHookRegistered
                                      ? 'is-warning'
                                      : 'is-muted'
                              }`}
                            >
                              {hookHealth?.claudeParseError
                                ? '格式异常'
                                : hookHealth?.claudeClientVerifiedAt && !hookHealth.claudeVerificationStale
                                  ? '用户已确认'
                                  : hookHealth?.claudeHookRegistered
                                    ? '待客户端确认'
                                    : '未登记'}
                            </span>
                          </div>
                          <p className="ps-muted-text">
                            保留已有用户检查：<strong>{hookHealth?.claudeOtherHooksCount ?? 0}</strong> 条。
                            检查出错或超时时，能否拦截取决于软件版本和设置。非交互模式不会弹窗。
                          </p>
                          <div className="ps-btn-row">
                            <button
                              type="button"
                              className="dt-btn"
                              disabled={isBusy}
                              onClick={() => onRequestPlan(['hooks'])}
                            >
                              {hookHealth?.claudeHookRegistered ? '预览更新检查' : '预览安装检查'}
                            </button>
                            {hookHealth?.claudeHookRegistered && (
                              <>
                                <button
                                  type="button"
                                  className="dt-btn-primary"
                                  disabled={isBusy}
                                  onClick={() => onRecordClientVerified('claude_manager')}
                                >
                                  我已在 Claude 中测试通过
                                </button>
                                <button
                                  type="button"
                                  className="dt-btn-ghost"
                                  disabled={isBusy}
                                  onClick={() => onUninstallHook('claude_manager')}
                                >
                                  <Trash2 size={12} />
                                  <span>仅卸载松松检查</span>
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      )}

                      <div className="ps-btn-row">
                        <button
                          type="button"
                          className="dt-btn"
                          disabled={!hookHealth?.scriptInstalled || isBusy}
                          onClick={onTestHook}
                        >
                          {busyKey === 'test-hook' ? '演练中…' : '用示例测试本机检查'}
                        </button>
                      </div>

                      {hookTestEval && hookTestEval.status !== 'idle' ? (
                        <div
                          className={`ps-inline-feedback ${
                            hookTestEval.status === 'false_positive'
                              ? 'is-risk'
                              : hookTestEval.passed
                                ? 'is-info'
                                : 'is-warning'
                          }`}
                          role="status"
                        >
                          <AlertTriangle size={14} />
                          <span>
                            <strong>{hookTestEval.label}：</strong>
                            {hookTestEval.detail}
                          </span>
                        </div>
                      ) : hookTestResult ? (
                        <div className="ps-inline-feedback is-warning" role="status">
                          <AlertTriangle size={14} />
                          <span>
                            {hookTestResult.message}（仅测试了一条消息，还需在软件中验证）
                          </span>
                        </div>
                      ) : null}
                    </>
                  )}
                </>
              )}

              {activeCard.id === 'files' && (
                <>
                  <div className="ps-detail-card">
                    <strong>项目敏感文件保护</strong>
                    <div className="ps-inline-inputs" style={{ width: '100%' }}>
                      <input
                        type="text"
                        className="dt-input dt-input-mono"
                        style={{ flex: 1, minWidth: 180 }}
                        aria-label="共享项目目录路径"
                        value={workspaceInput}
                        onChange={(e) => onWorkspaceInputChange(e.target.value)}
                        placeholder="输入要检查的项目目录"
                        disabled={!backendConnected}
                      />
                      <button
                        type="button"
                        className="dt-btn"
                        disabled={!backendConnected || !workspaceInput.trim() || isBusy}
                        onClick={onApplyWorkspacePath}
                      >
                        检查此项目
                      </button>
                      <button
                        type="button"
                        className="dt-btn-primary"
                        disabled={!backendConnected || isBusy}
                        onClick={() => onRequestPlan(['file_deny', 'antiprobe'])}
                      >
                        预览保护改动
                      </button>
                    </div>
                    <div className="ps-card-meta">
                      点「预览保护改动」，核对文件后再保存。Claude 的拒读规则只限制 Read 工具。
                      <code>.codexignore</code> 只提示忽略。终端或插件仍能读到时，请把密钥移出项目，并检查插件权限。
                    </div>
                    {fileVerify && fileVerify.files.length > 0 && (
                      <div className="ps-file-list">
                        {fileVerify.files.slice(0, 8).map((f) => (
                          <div key={f.relativePath} className="ps-file-row">
                            <code className="dt-row-mono">{f.relativePath}</code>
                            <span
                              className={`ps-badge ${
                                f.protectionLevel === 'official_deny'
                                  ? 'is-info'
                                  : f.protectionLevel === 'soft_ignore_only'
                                    ? 'is-muted'
                                    : 'is-risk'
                              }`}
                            >
                              {f.protectionLevel === 'official_deny'
                                ? '已限制 Read'
                                : f.protectionLevel === 'soft_ignore_only'
                                  ? '只提示忽略'
                                  : '未覆盖'}
                            </span>
                          </div>
                        ))}
                        {(fileVerify.unreadableEntries && fileVerify.unreadableEntries > 0) ||
                        fileVerify.truncated ||
                        fileVerify.depthLimited ? (
                          <div className="ps-card-meta">
                            检查不全：
                            {fileVerify.unreadableEntries ? ` ${fileVerify.unreadableEntries} 项不可读` : ''}
                            {fileVerify.truncated ? ' · 超出文件数量上限已截断' : ''}
                            {fileVerify.depthLimited ? ' · 超出最大扫描深度' : ''}
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>

                  {/* Restored: Create clean workspace without OS username in path */}
                  <div className="ps-detail-card">
                    <strong>建一个不含真名的干净项目目录</strong>
                    <p className="ps-muted-text">
                      类似 <code>C:\Users\你的名字</code> 的路径会顺带把系统用户名发给 AI，可新建一个不含真名的工作目录。
                    </p>
                    <div className="ps-inline-inputs">
                      <input
                        type="text"
                        className="dt-input dt-input-mono"
                        style={{ flex: 1, minWidth: 140 }}
                        aria-label="干净目录名称"
                        value={cleanProjectName}
                        onChange={(e) => setCleanProjectName(e.target.value)}
                        placeholder="safe-proj"
                        disabled={!backendConnected}
                      />
                      <button
                        type="button"
                        className="dt-btn"
                        disabled={!backendConnected || !onCreateCleanWorkspace || !cleanProjectName.trim() || isBusy}
                        onClick={() => void onCreateCleanWorkspace?.(cleanProjectName.trim())}
                      >
                        {busyKey === 'clean-ws' ? '创建中…' : '创建'}
                      </button>
                    </div>
                  </div>

                  {/* Restored: Git remote credential leak check */}
                  <div className="ps-detail-card">
                    <div className="ps-card-head">
                      <strong>Git 远程地址凭据检查</strong>
                      <span
                        className={`ps-badge ${
                          !backendConnected
                            ? 'is-muted'
                            : report?.workspace.gitRemoteHasRisk
                              ? 'is-risk'
                              : 'is-info'
                        }`}
                      >
                        {!backendConnected
                          ? '未检查'
                          : report?.workspace.gitRemoteHasRisk
                            ? '存在风险'
                            : '未发现风险'}
                      </span>
                    </div>
                    <p className="ps-muted-text">
                      {!backendConnected
                        ? '连接桌面端后可检查项目 Git 远程地址是否混入账号密码或令牌。'
                        : report?.workspace.gitRemoteHasRisk
                          ? '远程地址里可能有密码。先在代码托管网站撤销旧令牌，再复制不含密码的仓库地址。在 Git 工具的远程仓库设置中替换地址，保存后重新检查。'
                          : '当前工作区未发现明文密码写进 Git 远程地址。'}
                    </p>
                  </div>
                </>
              )}

              {activeCard.id === 'mcp' && (
                <div className="ps-detail-card">
                  <div className="ps-card-head">
                    <strong>MCP 工具权限</strong>
                    <button
                      type="button"
                      className="dt-btn"
                      disabled={!backendConnected || isBusy}
                      onClick={onRescan}
                    >
                      <RefreshCw size={12} className={busyKey === 'scan' ? 'spin' : undefined} />
                      <span>重新检查</span>
                    </button>
                  </div>
                  {!backendConnected ? (
                    <p className="ps-muted-text">桌面应用只读取 MCP 设置，不显示完整密钥。</p>
                  ) : !mcpAudit ? (
                    <p className="ps-muted-text">点「重新检查」查看权限。</p>
                  ) : (
                    <>
                      <div className="ps-card-meta">{mcpAudit.summary}</div>
                      {(mcpAudit.highRiskCount > 0 || mcpAudit.mediumRiskCount > 0) && (
                        <div className="ps-detail-card">
                          <strong>先处理高权限插件</strong>
                          <ol className="ps-muted-text">
                            <li>记下下方标红的插件名，在「技能与 MCP」里找到它。</li>
                            <li>不用就停用。还要用时，只授权当前项目，移除不需要的目录。</li>
                            <li>如果密码写在配置里，先在服务商处更换密码，再按插件说明改用安全存储。</li>
                            <li>保存后重启对应软件，回到这里点「重新检查」。</li>
                          </ol>
                          <button type="button" className="dt-btn-primary" onClick={() =>
                            window.dispatchEvent(new CustomEvent('songsong-navigate', { detail: { page: 'extensions-hub' } }))}>
                            去管理插件
                          </button>
                        </div>
                      )}
                      {mcpAudit.unreadableConfigs && mcpAudit.unreadableConfigs.length > 0 && (
                        <div className="ps-file-list">
                          {mcpAudit.unreadableConfigs.map((u) => (
                            <div key={u.path} className="ps-file-row">
                              <span>
                                <span className="dt-tag" style={{ marginRight: 6 }}>{u.client}</span>
                                <code className="dt-row-mono">{u.path}</code>
                              </span>
                              <span className="ps-badge is-warning">{u.reason}</span>
                            </div>
                          ))}
                        </div>
                      )}
                      {mcpAudit.servers.length > 0 ? (
                        <div className="ps-mcp-list">
                          {mcpAudit.servers.map((srv) => (
                            <div key={`${srv.client}:${srv.configPath}:${srv.serverName}`} className="ps-mcp-row">
                              <div className="ps-mcp-top">
                                <span className="dt-tag">{srv.client}</span>
                                <strong>{srv.serverName}</strong>
                                <span
                                  className={`ps-badge ${
                                    srv.riskLevel === 'high'
                                      ? 'is-risk'
                                      : srv.riskLevel === 'medium'
                                        ? 'is-warning'
                                        : 'is-info'
                                  }`}
                                >
                                  {srv.riskLevel === 'high'
                                    ? '高权限'
                                    : srv.riskLevel === 'medium'
                                      ? '权限提醒'
                                      : '暂未见高危权限'}
                                </span>
                              </div>
                              {srv.risks.map((flag, idx) => (
                                <div key={`${flag.code}-${idx}`} className="ps-mcp-risk-line">
                                  <span className={`ps-badge ${flag.severity === 'high' ? 'is-risk' : 'is-warning'}`}>
                                    {flag.label}
                                  </span>
                                  <span>{flag.detail}</span>
                                </div>
                              ))}
                              {srv.commandSummary && (
                                <code className="dt-row-mono">{srv.commandSummary}</code>
                              )}
                              {(srv.riskLevel === 'high' || srv.riskLevel === 'medium') && (
                                <div className="ps-card-head" style={{ marginTop: 6 }}>
                                  <span className="ps-card-meta">
                                    {srv.risks.some((r) => /secret|env|key|token/i.test(r.code + r.label))
                                      ? '建议：先更换已暴露的密钥，再改用安全存储或停用此插件。'
                                      : srv.risks.some((r) => /dir|path|root|fs|scope/i.test(r.code + r.label))
                                        ? '建议：缩小目录授权范围，仅保留当前项目文件夹。'
                                        : '建议：若非必需可先停用；确认可信后再在客户端中使用。'}
                                  </span>
                                  <button
                                    type="button"
                                    className="dt-btn"
                                    onClick={() => openMcpInExtensions(srv.client)}
                                  >
                                    在技能与 MCP 中处理
                                  </button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="ps-card-meta">
                          {mcpAudit.highRiskCount || mcpAudit.mediumRiskCount
                            ? '部分权限详情未加载，请重新检查。'
                            : '已读的设置中没有启用的 MCP 工具。'}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {activeCard.id === 'telemetry' && (
                <>
                  <div className="ps-card-head">
                    <span className="ps-card-meta">
                      先预览可关闭的选项。其余请在对应软件的隐私设置里关闭使用统计，重启后重新检查。与 AI 对话仍需联网。
                    </span>
                    <button
                      type="button"
                      className="dt-btn-primary"
                      disabled={!backendConnected || isBusy}
                      onClick={() => onRequestPlan(['telemetry'])}
                    >
                      预览关闭改动
                    </button>
                  </div>
                  {visibleTelemetrySwitches.length > 0 ? (
                    <div className="ps-file-list">
                      {visibleTelemetrySwitches.map((sw) => (
                        <div key={`${sw.agent}:${sw.key}`} className="ps-file-row">
                          <span>
                            <span className="dt-tag" style={{ marginRight: 6 }}>{sw.agent}</span>
                            <code className="dt-row-mono">{sw.key}</code>
                          </span>
                          <span className={`ps-badge ${sw.hardened ? 'is-info' : 'is-muted'}`}>
                            {sw.hardened ? `已关闭 (${sw.value})` : `未关闭 (${sw.value})`}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="ps-card-meta">
                      {backendConnected ? '没找到这个软件的上报设置。' : '请在桌面应用中查看设置。'}
                    </div>
                  )}

                  {/* Restored: System & Process Privacy Environment Variables */}
                  <div className="ps-detail-card">
                    <strong>系统与进程隐私环境变量（只读）</strong>
                    <p className="ps-muted-text">
                      {backendConnected && report?.environment
                        ? `${report.environment.os} / ${report.environment.arch} · 检测到含敏感词的环境变量名 ${report.environment.sensitiveEnvKeyCount} 个`
                        : '连接桌面端后可查看系统级禁用遥测环境变量。'}
                    </p>
                    {backendConnected && report?.environment && (
                      <div className="ps-env-list">
                        {[
                          { name: 'DO_NOT_TRACK', on: report.environment.doNotTrack },
                          { name: 'OTEL_SDK_DISABLED', on: report.environment.otelDisabled },
                          { name: 'DISABLE_TELEMETRY', on: report.environment.disableTelemetry },
                        ].map((flag) => (
                          <span key={flag.name} className="ps-env-item" data-on={flag.on}>
                            <span
                              className="dt-dot"
                              style={{ opacity: 1, background: flag.on ? 'var(--dt-ok)' : 'var(--dt-warn)' }}
                            />
                            {flag.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Read-only username path exposure check */}
                  <div className="ps-detail-card">
                    <strong>本机路径用户名暴露检查（只读）</strong>
                    <p className="ps-muted-text">
                      {report?.workspace.exposesUsernameInPath
                        ? '当前项目路径包含你的系统用户名，向 AI 发送完整路径时可能会暴露本机用户名。'
                        : '当前项目路径未明显暴露系统用户名。'}
                    </p>
                    {report?.workspace.exposesUsernameInPath && (
                      <div className="ps-btn-row">
                        <button
                          type="button"
                          className="dt-btn"
                          onClick={() => setSelectedScenario('files')}
                        >
                          去创建不含真名的项目目录 →
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}

              {activeCard.id === 'network' && (
                <div className="ps-detail-card">
                  <strong>{activeCard.statusLabel}</strong>
                  <p className="ps-muted-text">{activeCard.evidence}</p>
                  {lastObserve && (
                    <p className="ps-card-meta">{lastObserve.summary}</p>
                  )}
                  <p className="ps-card-meta">
                    这里只显示本机设置和连接，网站看到的 IP 可能不同。
                  </p>
                  <div className="ps-btn-row">
                    <button
                      type="button"
                      className="dt-btn-primary"
                      onClick={() => onOpenTab('network')}
                    >
                      打开网络连接管理 →
                    </button>
                  </div>
                </div>
              )}

              {activeCard.id === 'fingerprint' && (
                <div className="ps-detail-card">
                  <strong>软件设备编号（{activeCard.statusLabel}）</strong>
                  <p className="ps-muted-text">{activeCard.evidence}</p>
                  <p className="ps-card-meta">
                    只改软件编号，不改 Windows 设备编号或网卡地址。
                  </p>
                  {backendConnected && report && report.localIds.length > 0 && (
                    <div className="ps-file-list">
                      {report.localIds.map((item) => (
                        <div key={item.id} className="ps-file-row">
                          <span className="ps-card-meta">{item.agent} · {item.label}</span>
                          <code className="dt-row-mono">{item.maskedValue || '存在'}</code>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="ps-btn-row">
                    <button
                      type="button"
                      className="dt-btn-primary"
                      onClick={() => onOpenTab('fingerprint')}
                    >
                      设置账号设备编号 →
                    </button>
                  </div>
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* 3. Quick Actions Bar (matches user mockup: 检查一段文字 / 怀疑刚才误发了？ / 松松看了什么) */}
      <section className="dt-group ps-quick-actions-bar" aria-label="常用操作">
        <div className="ps-quick-actions-left">
          <span className="ps-card-meta">常用操作</span>
          <button
            type="button"
            className="ps-quick-action-btn"
            onClick={() => (onOpenTextChecker ? onOpenTextChecker() : onOpenTab('redact'))}
          >
            <ScanText size={14} aria-hidden="true" />
            <span>检查一段文字</span>
          </button>
          <button
            type="button"
            className="ps-quick-action-btn"
            onClick={() => onOpenLeakRemediation?.()}
          >
            <LifeBuoy size={14} aria-hidden="true" />
            <span>怀疑刚才误发了？</span>
          </button>
          <button
            type="button"
            className="ps-quick-action-btn"
            onClick={(event) => {
              previousTrigger.current = event.currentTarget;
              setSelectedScenario('fingerprint');
            }}
          >
            <Fingerprint size={14} aria-hidden="true" />
            <span>查看设备编号</span>
          </button>
        </div>
        <button
          type="button"
          className="ps-quick-action-btn"
          onClick={() => onOpenSelfData?.()}
        >
          <Eye size={14} aria-hidden="true" />
          <span>松松看了什么</span>
        </button>
      </section>

      {/* 4. Quiet Reassurance & Auxiliary Links */}
      <div className="ps-overview-footer">
        <span className="ps-reassurance-line">
          <ShieldCheck size={13} aria-hidden="true" />
          <span>只检查本机设置和连接。更改前会展示影响范围，外部网络测试另行确认。</span>
        </span>
        <div className="ps-btn-row">
          <button type="button" className="dt-btn-ghost" onClick={onOpenSupportScope}>
            <span>支持范围</span>
          </button>
        </div>
      </div>
    </div>
  );
}
