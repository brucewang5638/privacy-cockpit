import { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  Globe,
  MailWarning,
  PlugZap,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type {
  EvaluatePrivacyOverviewInput,
  PrivacyOverviewConclusion,
  PrivacyOverviewRowState,
} from '../../services/privacyStatusModel';
import type {
  FileProtectionVerifyReport,
  HookHealthReport,
  HookSelfTestResult,
  McpAuditReport,
  PrivacyAuditReport,
} from '../../services/privacyShieldService';

export type PrivacyTabId = 'overview' | 'redact' | 'network' | 'history';

interface PrivacyOverviewTabProps {
  selectedAgent: string;
  conclusion: PrivacyOverviewConclusion;
  overviewInput: EvaluatePrivacyOverviewInput;
  report: PrivacyAuditReport | null;
  hookHealth: HookHealthReport | null;
  fileVerify: FileProtectionVerifyReport | null;
  mcpAudit: McpAuditReport | null;
  hookTestResult: HookSelfTestResult | null;
  workspaceInput: string;
  busyKey: string | null;
  onWorkspaceInputChange: (val: string) => void;
  onApplyWorkspacePath: () => void;
  onPrimaryAction: (action: PrivacyOverviewConclusion['primaryAction']) => void;
  onRescan: () => void;
  onRequestPlan: (actions: string[]) => void;
  onTestHook: () => void;
  onRecordClientVerified: (client: 'codex' | 'claude_manager') => void;
  onUninstallHook: (client: 'codex' | 'claude_manager') => void;
  onOpenTab: (tab: PrivacyTabId) => void;
  onOpenSupportScope: () => void;
}

const ROW_ICONS: Record<PrivacyOverviewRowState['id'], React.ReactNode> = {
  prompt_hook: <MailWarning size={16} />,
  file_access: <FolderOpen size={16} />,
  telemetry: <Activity size={16} />,
  mcp: <PlugZap size={16} />,
  network: <Globe size={16} />,
};

export function PrivacyOverviewTab({
  selectedAgent,
  conclusion,
  report,
  hookHealth,
  fileVerify,
  mcpAudit,
  hookTestResult,
  workspaceInput,
  busyKey,
  onWorkspaceInputChange,
  onApplyWorkspacePath,
  onPrimaryAction,
  onRescan,
  onRequestPlan,
  onTestHook,
  onRecordClientVerified,
  onUninstallHook,
  onOpenTab,
  onOpenSupportScope,
}: PrivacyOverviewTabProps) {
  const [expandedRow, setExpandedRow] = useState<PrivacyOverviewRowState['id'] | null>(null);
  const backendConnected = Boolean(report?.backendConnected);
  const isBusy = busyKey !== null;

  const isCodexScope = selectedAgent === 'codex';
  const isClaudeScope = selectedAgent === 'claude_manager';
  const showCodex = selectedAgent === 'all' || isCodexScope;
  const showClaude = selectedAgent === 'all' || isClaudeScope;

  const visibleTelemetrySwitches = (report?.telemetrySwitches ?? []).filter((sw) => {
    if (isCodexScope) return sw.agent === 'Codex';
    if (isClaudeScope) return sw.agent === 'Claude Code';
    return true;
  });

  const handleRowClick = (rowId: PrivacyOverviewRowState['id']) => {
    if (rowId === 'network') {
      onOpenTab('network');
      return;
    }
    setExpandedRow((cur) => (cur === rowId ? null : rowId));
  };

  return (
    <div className="ps-stack">
      {/* 1. Single Conclusion Hero Banner + Single Primary CTA */}
      <section
        className={`dt-group ps-hero${
          conclusion.pillTone === 'risk'
            ? ' is-risk'
            : conclusion.pillTone === 'warning'
              ? ' is-warn'
              : ''
        }`}
        aria-label="当前结论"
      >
        <div className="ps-hero-copy">
          <h2 className="ps-hero-title">{conclusion.headline}</h2>
          <p className="ps-hero-desc">{conclusion.detail}</p>
        </div>
        <button
          type="button"
          className="dt-btn-primary"
          disabled={isBusy}
          onClick={() => {
            if (conclusion.primaryAction === 'verify_hook') {
              setExpandedRow('prompt_hook');
            } else if (conclusion.primaryAction === 'review_mcp') {
              setExpandedRow('mcp');
            } else {
              onPrimaryAction(conclusion.primaryAction);
            }
          }}
        >
          {conclusion.primaryLabel}
        </button>
      </section>

      {/* 2. Compact 5-Row Protection List */}
      <section className="dt-group" aria-label="保护项目">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">保护项目</span>
          <div className="ps-btn-row">
            <span className="ps-card-meta">
              {report?.workspace.workspaceSelected
                ? `项目：${report.workspace.workspacePath}`
                : '未选共享项目'}
              {report?.backendConnected && report.scannedAt > 0
                ? ` · 上次检查 ${new Date(report.scannedAt * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : ''}
            </span>
            <button
              type="button"
              className="dt-btn-ghost"
              disabled={isBusy || !backendConnected}
              onClick={onRescan}
            >
              <RefreshCw size={12} className={busyKey === 'scan' ? 'spin' : undefined} />
              <span>重新检查</span>
            </button>
          </div>
        </div>

        <div className="ps-overview-list">
          {conclusion.rows.map((row) => {
            const isOpen = expandedRow === row.id;
            return (
              <div key={row.id} className="ps-overview-group">
                <button
                  type="button"
                  className="ps-overview-row"
                  aria-expanded={row.id === 'network' ? undefined : isOpen}
                  onClick={() => handleRowClick(row.id)}
                >
                  <span className="ps-overview-icon" aria-hidden="true">
                    {ROW_ICONS[row.id]}
                  </span>
                  <div className="ps-overview-copy">
                    <div className="ps-overview-title">{row.title}</div>
                    <div className="ps-overview-evidence">{row.evidence}</div>
                  </div>
                  <span className={`ps-badge is-${row.tone}`}>{row.statusLabel}</span>
                  <span className="ps-overview-action">
                    <span>{row.actionLabel}</span>
                    {row.id === 'network' || !isOpen ? (
                      <ChevronRight size={14} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={14} aria-hidden="true" />
                    )}
                  </span>
                </button>

                {/* Inline Expanded Evidence Panels */}
                {isOpen && row.id === 'prompt_hook' && (
                  <div className="ps-overview-detail">
                    {!backendConnected ? (
                      <p className="ps-muted-text">
                        发送前检查通过官方 <code>UserPromptSubmit</code> Hook 在提交消息前检查敏感凭据。打开桌面端后可读取本机钩子状态并预览合并改动。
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
                                    ? '已记录验证'
                                    : hookHealth?.codexHookRegistered
                                      ? '待客户端确认'
                                      : '未登记'}
                              </span>
                            </div>
                            <p className="ps-muted-text">
                              保留已有用户检查：<strong>{hookHealth?.codexOtherHooksCount ?? 0}</strong> 条。
                              {hookHealth?.codexHookRegistered
                                ? ' 请在 Codex CLI 中执行 /hooks 审查并信任新增/变更的规则，然后用一条含合成假密钥的消息与一条普通消息完成正反验证。'
                                : ' 写入前会生成改动预览并保留你原有的全部检查。'}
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
                                    我已在 Codex 实测通过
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
                                    ? '已记录验证'
                                    : hookHealth?.claudeHookRegistered
                                      ? '待客户端确认'
                                      : '未登记'}
                              </span>
                            </div>
                            <p className="ps-muted-text">
                              保留已有用户检查：<strong>{hookHealth?.claudeOtherHooksCount ?? 0}</strong> 条。
                              脚本异常或超时时的阻断能力取决于客户端版本与配置（非交互模式不会弹出确认窗）。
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
                                    我已在 Claude 实测通过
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
                            {busyKey === 'test-hook' ? '演练中…' : '用合成样例测本地脚本'}
                          </button>
                          <button type="button" className="dt-btn-ghost" onClick={() => onOpenTab('redact')}>
                            管理 8 类防泄密规则 →
                          </button>
                        </div>

                        {hookTestResult && (
                          <div
                            className={`ps-inline-feedback ${hookTestResult.blocked ? 'is-info' : 'is-warning'}`}
                            role="status"
                          >
                            <AlertTriangle size={14} />
                            <span>
                              {hookTestResult.message}（仅验证本地脚本，不等同客户端实际拦截已生效）
                            </span>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}

                {isOpen && row.id === 'file_access' && (
                  <div className="ps-overview-detail">
                    <div className="ps-inline-inputs" style={{ width: '100%' }}>
                      <input
                        type="text"
                        className="dt-input dt-input-mono"
                        style={{ flex: 1, minWidth: 220 }}
                        aria-label="共享项目目录路径"
                        value={workspaceInput}
                        onChange={(e) => onWorkspaceInputChange(e.target.value)}
                        placeholder="输入具体项目目录路径（不会默认使用用户主目录）"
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
                      项目目录由同一台电脑上的所有账号共用。<code>permissions.deny</code> 仅限制 Claude 内置 Read 工具；<code>.codexignore</code> 仅为软忽略提示，不能完全阻止终端命令或 MCP 读取。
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
                                ? 'Read 拒绝规则'
                                : f.protectionLevel === 'soft_ignore_only'
                                  ? '仅有软提示'
                                  : '未覆盖'}
                            </span>
                          </div>
                        ))}
                        {fileVerify.unreadableEntries && fileVerify.unreadableEntries > 0 ? (
                          <div className="ps-card-meta">
                            另有 {fileVerify.unreadableEntries} 项目录或文件无法读取（检查不全）。
                          </div>
                        ) : null}
                      </div>
                    )}
                  </div>
                )}

                {isOpen && row.id === 'telemetry' && (
                  <div className="ps-overview-detail">
                    <div className="ps-card-head">
                      <span className="ps-card-meta">
                        逐项核对官方可选上报与显式 OTLP 导出开关；正常 AI 对话请求仍需联网。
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
                        {backendConnected ? '未检测到对应客户端的官方上报配置文件。' : '连接桌面端后可核对本机开关明细。'}
                      </div>
                    )}
                  </div>
                )}

                {isOpen && row.id === 'mcp' && (
                  <div className="ps-overview-detail">
                    {!backendConnected ? (
                      <p className="ps-muted-text">连接桌面端后将只读扫描 MCP 配置，绝不回显明文密钥值。</p>
                    ) : !mcpAudit ? (
                      <p className="ps-muted-text">尚未完成扫描，点击顶部「重新检查」即可。</p>
                    ) : (
                      <>
                        <div className="ps-card-meta">{mcpAudit.summary}</div>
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
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="ps-card-meta">在已读取的配置中暂未发现已启用的 MCP 插件。</div>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. Subtle Scope Footer */}
      <div className="ps-overview-footer">
        <span>切换客户端时会更新检查结果。项目文件仍由各账号共用。</span>
        <button type="button" className="dt-btn-ghost" onClick={onOpenSupportScope}>
          <span>查看支持范围</span>
          <ChevronRight size={13} />
        </button>
      </div>
    </div>
  );
}
