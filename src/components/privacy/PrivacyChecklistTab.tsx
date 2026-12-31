import { useMemo, useState } from 'react';
import { maskAccountLabel } from '../../utils/privacy';
import {
  AlertTriangle,
  Box,
  ChevronRight,
  CircleCheck,
  Fingerprint,
  FolderLock,
  PlugZap,
  Radio,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type {
  ExportSandboxResult,
  FileProtectionVerifyReport,
  FingerprintProfileView,
  HardeningPreviewResult,
  HookHealthReport,
  HookSelfTestResult,
  McpAuditReport,
  PrivacyAuditReport,
  RunningClientWarning,
} from '../../services/privacyShieldService';

export type PrivacyTabId = 'checklist' | 'redact' | 'network' | 'advanced';

export interface PriorityRiskItem {
  id: string;
  severity: 'risk' | 'warning';
  title: string;
  summary: string;
  targetTab: PrivacyTabId;
  actionLabel: string;
  canPreviewFix?: boolean;
}

export interface FingerprintAccountOption {
  platformId: string;
  accountId: string;
  label: string;
}

interface PrivacyChecklistTabProps {
  report: PrivacyAuditReport | null;
  hookHealth: HookHealthReport | null;
  fileVerify: FileProtectionVerifyReport | null;
  mcpAudit: McpAuditReport | null;
  fingerprints: FingerprintProfileView[];
  accountOptions: FingerprintAccountOption[];
  lastSandboxExport: ExportSandboxResult | null;
  runningClients: RunningClientWarning[];
  highRiskCount: number;
  pieceDone: [boolean, boolean, boolean, boolean, boolean];
  risks: PriorityRiskItem[];
  preview: HardeningPreviewResult | null;
  busyKey: string | null;
  hookTestResult: HookSelfTestResult | null;
  onOneClickProtect: () => void;
  onPreviewHardening: () => void;
  onApplyHardening: () => void;
  onInstallHooks: () => void;
  onTestHook: () => void;
  onLockSensitiveFiles: () => void;
  onVerifyFiles: () => void;
  onAuditMcp: () => void;
  onGenerateFingerprint: (account: FingerprintAccountOption) => void;
  onApplyFingerprint: (account: FingerprintAccountOption) => void;
  onExportSandbox: () => void;
  onCreateCleanWorkspace: (projectName: string) => Promise<void>;
  onRecheckProcesses: () => void;
  onSelectTab: (tab: PrivacyTabId) => void;
  onNotice: (text: string, error?: boolean) => void;
}

/**
 * 5-piece interlocking shield SVG representing the 5 modular defenses:
 * piece 0 (top-left)  -> 发前门卫
 * piece 1 (top-right) -> 锁私密文件
 * piece 2 (mid-left)  -> 关数据上报
 * piece 3 (mid-right) -> MCP 审计
 * piece 4 (bottom)    -> 模拟指纹
 */
function ModularShieldSvg({
  pieces,
  size = 40,
}: {
  pieces: [boolean, boolean, boolean, boolean, boolean];
  size?: number;
}) {
  const complete = pieces.every(Boolean);
  return (
    <svg
      className={`ps-shield-svg${complete ? ' is-complete' : ''}`}
      width={size}
      height={Math.round(size * 1.12)}
      viewBox="0 0 40 45"
      aria-hidden="true"
    >
      {/* Piece 1: Top-left */}
      <path
        className={`ps-shield-piece${pieces[0] ? ' is-done' : ''}`}
        d="M19.3 2.5 L4 8 L4 16.5 L19.3 16.5 Z"
      />
      {/* Piece 2: Top-right */}
      <path
        className={`ps-shield-piece${pieces[1] ? ' is-done' : ''}`}
        d="M20.7 2.5 L36 8 L36 16.5 L20.7 16.5 Z"
      />
      {/* Piece 3: Mid-left */}
      <path
        className={`ps-shield-piece${pieces[2] ? ' is-done' : ''}`}
        d="M4 18 L19.3 18 L19.3 28.5 L5.6 28.5 C4.6 25.3 4.1 21.8 4 18 Z"
      />
      {/* Piece 4: Mid-right */}
      <path
        className={`ps-shield-piece${pieces[3] ? ' is-done' : ''}`}
        d="M20.7 18 L36 18 C35.9 21.8 35.4 25.3 34.4 28.5 L20.7 28.5 Z"
      />
      {/* Piece 5: Bottom apex */}
      <path
        className={`ps-shield-piece${pieces[4] ? ' is-done' : ''}`}
        d="M6.2 30 L33.8 30 C31.4 35.7 26.7 39.8 20 42.5 C13.3 39.8 8.6 35.7 6.2 30 Z"
      />
      {complete && (
        <path
          className="ps-shield-check"
          d="M13.5 22.8 L18.2 27.5 L27 17.8"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

function PieceSlotMarker({ activeIndex, done }: { activeIndex: 0 | 1 | 2 | 3 | 4; done: boolean }) {
  return (
    <span className={`ps-slot-marker${done ? ' is-done' : ''}`} aria-hidden="true">
      {[0, 1, 2, 3, 4].map((idx) => (
        <span
          key={idx}
          className={`ps-slot-dot${idx === activeIndex ? ' is-current' : ''}${idx === activeIndex && done ? ' is-done' : ''}`}
        />
      ))}
    </span>
  );
}

const PIECE_LABELS = ['发前门卫', '锁私密文件', '关数据上报', 'MCP 审计', '模拟指纹'] as const;

const DEFAULT_FINGERPRINT_ACCOUNT: FingerprintAccountOption = {
  platformId: 'local',
  accountId: 'default',
  label: '本机通用默认配置',
};

export function PrivacyChecklistTab({
  report,
  hookHealth,
  fileVerify,
  mcpAudit,
  fingerprints,
  accountOptions,
  lastSandboxExport,
  runningClients,
  highRiskCount,
  pieceDone,
  risks,
  preview,
  busyKey,
  hookTestResult,
  onOneClickProtect,
  onPreviewHardening,
  onApplyHardening,
  onInstallHooks,
  onTestHook,
  onLockSensitiveFiles,
  onVerifyFiles,
  onAuditMcp,
  onGenerateFingerprint,
  onApplyFingerprint,
  onExportSandbox,
  onCreateCleanWorkspace,
  onRecheckProcesses,
  onSelectTab,
  onNotice,
}: PrivacyChecklistTabProps) {
  const [cleanProjectName, setCleanProjectName] = useState('safe-proj');
  const effectiveAccounts = useMemo<FingerprintAccountOption[]>(
    () => (accountOptions.length > 0 ? accountOptions : [DEFAULT_FINGERPRINT_ACCOUNT]),
    [accountOptions],
  );
  const [selectedFpKey, setSelectedFpKey] = useState<string>('');

  const activeFpAccount = useMemo(() => {
    const found = effectiveAccounts.find((a) => `${a.platformId}:${a.accountId}` === selectedFpKey);
    return found ?? effectiveAccounts[0];
  }, [effectiveAccounts, selectedFpKey]);

  const activeFpProfile = useMemo(() => {
    const key = `${activeFpAccount.platformId}:${activeFpAccount.accountId}`;
    return fingerprints.find((f) => f.accountKey === key) ?? null;
  }, [activeFpAccount, fingerprints]);

  const backendConnected = Boolean(report?.backendConnected);
  const isBusy = busyKey !== null;
  const doneCount = pieceDone.filter(Boolean).length;
  const allComplete = backendConnected && doneCount === 5;

  const uniqueRunningNames = useMemo(
    () => Array.from(new Set(runningClients.map((c) => c.client))),
    [runningClients],
  );

  // Piece 1 status
  const hookInstalled = Boolean(
    hookHealth?.scriptInstalled && (hookHealth.claudeHookRegistered || hookHealth.codexHookRegistered),
  );
  const hookBadge = !backendConnected
    ? { label: '需桌面端', tone: 'muted' }
    : hookHealth?.definitionChanged
      ? { label: '脚本有变动 · 需更新', tone: 'warning' }
      : pieceDone[0]
        ? { label: '已拼好', tone: 'safe' }
        : { label: '未开启', tone: 'muted' };

  // Piece 2 status
  const exposedFilesCount =
    fileVerify?.files.filter((f) => f.protectionLevel === 'exposed').length ?? 0;
  const rulesInstalled = Boolean(report?.environment.antiprobeRulesInstalled);
  const claudeDenyOn = Boolean(fileVerify?.claudeDenyConfigured);
  const fileBadge = !backendConnected
    ? { label: '需桌面端', tone: 'muted' }
    : exposedFilesCount > 0
      ? { label: `发现 ${exposedFilesCount} 个未保护文件`, tone: 'risk' }
      : pieceDone[1]
        ? { label: '已拼好', tone: 'safe' }
        : claudeDenyOn || rulesInstalled || fileVerify?.codexIgnorePresent
          ? { label: '部分开启', tone: 'warning' }
          : { label: '未开启', tone: 'muted' };

  // Piece 3 status
  const totalSwitches = report?.telemetrySwitches.length ?? 0;
  const hardenedSwitches = report?.telemetrySwitches.filter((s) => s.hardened).length ?? 0;
  const telemetryBadge = !backendConnected
    ? { label: '需桌面端', tone: 'muted' }
    : totalSwitches === 0
      ? { label: '未检测到配置', tone: 'muted' }
      : pieceDone[2]
        ? { label: '已拼好', tone: 'safe' }
        : { label: `已关 ${hardenedSwitches}/${totalSwitches} 项`, tone: 'warning' };

  // Piece 4 status: MCP permission audit
  const mcpBadge = !backendConnected
    ? { label: '需桌面端', tone: 'muted' }
    : !mcpAudit
      ? { label: '待审计', tone: 'muted' }
      : mcpAudit.highRiskCount > 0
        ? { label: `高风险 ${mcpAudit.highRiskCount} 个`, tone: 'risk' }
        : mcpAudit.mediumRiskCount > 0
          ? { label: `存在提醒 ${mcpAudit.mediumRiskCount} 个`, tone: 'warning' }
          : mcpAudit.totalServers === 0
            ? { label: '未发现插件 · 已拼好', tone: 'safe' }
            : { label: '已拼好', tone: 'safe' };

  const flaggedMcpServers = mcpAudit?.servers.filter((s) => s.riskLevel !== 'low') ?? [];
  const cleanMcpServers = mcpAudit?.servers.filter((s) => s.riskLevel === 'low') ?? [];

  // Piece 5 status: Per-account simulated software fingerprint
  const appliedFpCount = fingerprints.filter((f) => Boolean(f.lastAppliedAt)).length;
  const fpBadge = !backendConnected
    ? { label: '需桌面端', tone: 'muted' }
    : activeFpProfile?.lastAppliedAt
      ? { label: '已拼好 · 已应用', tone: 'safe' }
      : appliedFpCount > 0
        ? { label: `已应用 ${appliedFpCount} 个账号`, tone: 'safe' }
        : activeFpProfile
          ? { label: '已生成 · 待应用', tone: 'warning' }
          : { label: '未启用', tone: 'muted' };

  const stripHeadline = !backendConnected
    ? '预览模式 · 打开桌面端后即可拼装隐私盾牌'
    : highRiskCount > 0
      ? `发现 ${highRiskCount} 个风险 · 盾牌已拼好 ${doneCount}/5 块`
      : allComplete
        ? '5/5 块盾牌组件已全部拼好'
        : `盾牌已拼好 ${doneCount}/5 块 · 搞定下方每个组件，盾牌就完整了`;

  const handleCreateClean = async () => {
    const trimmed = cleanProjectName.trim();
    if (!trimmed) {
      onNotice('请先输入一个英文文件夹名（例如 safe-proj）。', true);
      return;
    }
    await onCreateCleanWorkspace(trimmed);
  };

  return (
    <div className="ps-stack">
      {/* 1. Compact Shield Progress Tip Strip */}
      <section
        className={`dt-group ps-shield-strip${
          highRiskCount > 0 ? ' is-risk' : allComplete ? ' is-complete' : ''
        }`}
        aria-label="隐私盾牌拼装进度"
      >
        <div className="ps-shield-strip-left">
          <ModularShieldSvg pieces={pieceDone} size={38} />
          <div className="ps-shield-strip-copy">
            <div className="ps-shield-strip-title">{stripHeadline}</div>
            <div className="ps-piece-pills">
              {PIECE_LABELS.map((label, idx) => {
                const done = pieceDone[idx];
                return (
                  <span key={label} className={`ps-piece-pill${done ? ' is-done' : ''}`}>
                    <span className="ps-piece-pill-dot" aria-hidden="true" />
                    <span>{idx + 1} {label}</span>
                  </span>
                );
              })}
              <span className="ps-shield-note">修改前自动备份，随时可在「操作记录」里一键撤销</span>
            </div>
          </div>
        </div>

        <div className="ps-btn-row">
          <button
            type="button"
            className="dt-btn"
            disabled={isBusy}
            onClick={onPreviewHardening}
          >
            预览改动
          </button>
          <button
            type="button"
            className="dt-btn-primary"
            disabled={!backendConnected || isBusy || (pieceDone[0] && pieceDone[1] && pieceDone[2] && Boolean(mcpAudit))}
            onClick={onOneClickProtect}
          >
            <ShieldCheck size={13} />
            <span>
              {busyKey === 'one-click'
                ? '正在拼装…'
                : allComplete
                  ? '盾牌已完整'
                  : '一键拼齐盾牌'}
            </span>
          </button>
        </div>
      </section>

      {/* 2. Running-Client Restart Alert */}
      {uniqueRunningNames.length > 0 && (
        <div className="ps-restart-banner" role="status">
          <div className="ps-restart-banner-text">
            <AlertTriangle size={15} style={{ color: 'var(--dt-warn)', flexShrink: 0 }} />
            <span>
              检测到 <strong>{uniqueRunningNames.join('、')}</strong> 正在运行：修改隐私、指纹或代理设置后，请彻底退出再重新打开，新保护才会生效。
            </span>
          </div>
          <button
            type="button"
            className="dt-btn"
            disabled={isBusy}
            onClick={onRecheckProcesses}
          >
            <RefreshCw size={12} className={busyKey === 'processes' ? 'spin' : undefined} />
            <span>重新检测</span>
          </button>
        </div>
      )}

      {/* 3. Priority Risks (only shown when real risks exist) */}
      {risks.length > 0 && (
        <section className="dt-group ps-card">
          <div className="ps-card-head">
            <span className="ps-card-title">建议优先处理（{risks.length}）</span>
          </div>
          <div className="ps-risk-list">
            {risks.map((risk) => (
              <div key={risk.id} className="ps-risk-item">
                <div className="ps-risk-top">
                  <span className={`ps-badge ${risk.severity === 'risk' ? 'is-risk' : 'is-warning'}`}>
                    {risk.severity === 'risk' ? '高风险' : '待处理'}
                  </span>
                  <strong>{risk.title}</strong>
                </div>
                <p className="ps-risk-desc">{risk.summary}</p>
                <div className="ps-risk-actions">
                  {risk.canPreviewFix ? (
                    <button type="button" className="dt-btn-primary" onClick={onPreviewHardening}>
                      预览修复 →
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="dt-btn"
                      onClick={() => onSelectTab(risk.targetTab)}
                    >
                      {risk.actionLabel} →
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 4. Five Modular Shield Component Cards */}
      <section className="ps-piece-stack" aria-label="盾牌组件清单">
        {/* Piece 1/5: Prevent accidental password leaks */}
        <article className={`dt-group ps-piece-card${pieceDone[0] ? ' is-done' : ''}`}>
          <div className="ps-piece-head">
            <div className="ps-piece-head-left">
              <PieceSlotMarker activeIndex={0} done={pieceDone[0]} />
              <span className="dt-tag">组件 1/5</span>
              <ShieldAlert size={15} style={{ color: pieceDone[0] ? 'var(--dt-ok)' : 'var(--dt-accent)', flexShrink: 0 }} />
              <span className="ps-card-title">防手滑发密码给 AI</span>
              <span className={`ps-badge is-${hookBadge.tone}`}>{hookBadge.label}</span>
            </div>
            <div className="ps-btn-row">
              <button
                type="button"
                className="dt-btn-ghost"
                onClick={() => onSelectTab('redact')}
              >
                <span>自定义 8 类规则</span>
                <ChevronRight size={13} />
              </button>
              <button
                type="button"
                className="dt-btn"
                disabled={!backendConnected || !hookHealth?.scriptInstalled || isBusy}
                onClick={onTestHook}
              >
                {busyKey === 'test-hook' ? '测试中…' : '演练测试'}
              </button>
              <button
                type="button"
                className="dt-btn-primary"
                disabled={!backendConnected || isBusy}
                onClick={onInstallHooks}
              >
                {busyKey === 'install-hooks'
                  ? '安装中…'
                  : hookInstalled
                    ? '更新门卫'
                    : '一键安装门卫'}
              </button>
            </div>
          </div>

          <p className="ps-muted-text">
            给 Claude Code 和 Codex 装上发前门卫，不小心夹带 API Key、私钥或数据库密码时，发送前会自动拦住。
          </p>

          {hookHealth?.codexTrustStatus === 'requires_user_review' && (
            <div className="ps-inline-tip">
              <span>提示：Codex 首次会弹窗请你点一次「信任」后才生效。</span>
            </div>
          )}

          {hookTestResult && (
            <div
              className={`ps-inline-feedback ${hookTestResult.blocked ? 'is-safe' : 'is-warning'}`}
              role="status"
            >
              {hookTestResult.blocked ? <CircleCheck size={14} /> : <AlertTriangle size={14} />}
              <span>{hookTestResult.message}</span>
            </div>
          )}

          <details className="ps-details">
            <summary className="ps-details-summary">查看技术细节</summary>
            <div className="ps-details-body">
              <div>Claude Code：<code>UserPromptSubmit</code> {hookHealth?.claudeHookRegistered ? '已注册' : '未注册'}（{hookHealth?.claudeFailClosed ? '严格拦截已开' : '标准告警'}）</div>
              <div>Codex：<code>hooks.json</code> {hookHealth?.codexHookRegistered ? '已注册' : '未注册'}（状态：{hookHealth?.codexTrustStatus ?? '未知'}）</div>
              <div>脚本摘要：{hookHealth?.currentScriptSha256 ? `${hookHealth.currentScriptSha256.slice(0, 12)}…` : '尚未安装'}</div>
            </div>
          </details>
        </article>

        {/* Piece 2/5: Lock sensitive files */}
        <article className={`dt-group ps-piece-card${pieceDone[1] ? ' is-done' : ''}`}>
          <div className="ps-piece-head">
            <div className="ps-piece-head-left">
              <PieceSlotMarker activeIndex={1} done={pieceDone[1]} />
              <span className="dt-tag">组件 2/5</span>
              <FolderLock size={15} style={{ color: pieceDone[1] ? 'var(--dt-ok)' : 'var(--dt-accent)', flexShrink: 0 }} />
              <span className="ps-card-title">锁住私密文件，不让 AI 偷看</span>
              <span className={`ps-badge is-${fileBadge.tone}`}>{fileBadge.label}</span>
            </div>
            <div className="ps-btn-row">
              <button
                type="button"
                className="dt-btn"
                disabled={!backendConnected || isBusy}
                onClick={onVerifyFiles}
              >
                {busyKey === 'verify-files' ? '检查中…' : '重新检查目录'}
              </button>
              <button
                type="button"
                className="dt-btn-primary"
                disabled={!backendConnected || isBusy}
                onClick={onLockSensitiveFiles}
              >
                {busyKey === 'lock-files' ? '正在上锁…' : '锁住 .env 与私钥'}
              </button>
            </div>
          </div>

          <p className="ps-muted-text">
            禁止 AI 读取 <code>.env</code>、私钥（<code>.pem</code> / <code>.key</code>）等密码文件，并约束它不要乱查网卡和系统信息。
          </p>

          {fileVerify && fileVerify.files.length > 0 && (
            <div className="ps-file-list">
              {fileVerify.files.slice(0, 5).map((item) => {
                const badge =
                  item.protectionLevel === 'official_deny'
                    ? { label: '已禁止 Claude 读取', tone: 'info' }
                    : item.protectionLevel === 'soft_ignore_only'
                      ? { label: '仅软忽略', tone: 'warning' }
                      : { label: '未保护', tone: 'risk' };
                return (
                  <div key={item.relativePath} className="ps-file-row">
                    <code className="dt-row-mono">{item.relativePath}</code>
                    <span className={`ps-badge is-${badge.tone}`}>{badge.label}</span>
                  </div>
                );
              })}
              {fileVerify.files.length > 5 && (
                <div className="ps-card-meta">另有 {fileVerify.files.length - 5} 个敏感文件未全部列出</div>
              )}
            </div>
          )}

          <div className="ps-sub-box ps-sub-box-inline">
            <div className="ps-sub-box-head">
              <strong>建一个不含真名的干净目录</strong>
              <span className="ps-card-meta">比如 C:\Users\你的名字 会顺带暴露用户名</span>
            </div>
            <div className="ps-inline-inputs">
              <input
                type="text"
                className="dt-input dt-input-mono"
                style={{ width: 148 }}
                aria-label="干净目录名称"
                value={cleanProjectName}
                onChange={(e) => setCleanProjectName(e.target.value)}
                placeholder="safe-proj"
              />
              <button
                type="button"
                className="dt-btn"
                disabled={!backendConnected || isBusy}
                onClick={() => void handleCreateClean()}
              >
                {busyKey === 'clean-ws' ? '创建中…' : '创建'}
              </button>
            </div>
          </div>

          <details className="ps-details">
            <summary className="ps-details-summary">查看保护边界与技术细节</summary>
            <div className="ps-details-body">
              <div>Claude <code>permissions.deny</code>：{claudeDenyOn ? '已写入（仅拦截内置 Read 工具）' : '未写入'}</div>
              <div>Codex <code>.codexignore</code>：{fileVerify?.codexIgnorePresent ? '已存在（软忽略引导）' : '未创建'}</div>
              <div>防探测规则 <code>~/.codex/privacy-guard.md</code>：{rulesInstalled ? '已部署' : '未部署'}</div>
              <div>说明：终端命令与外部插件仍可能读文件，高敏感项目建议放进系统沙箱或虚拟机。</div>
            </div>
          </details>
        </article>

        {/* Piece 3/5: Turn off telemetry */}
        <article className={`dt-group ps-piece-card${pieceDone[2] ? ' is-done' : ''}`}>
          <div className="ps-piece-head">
            <div className="ps-piece-head-left">
              <PieceSlotMarker activeIndex={2} done={pieceDone[2]} />
              <span className="dt-tag">组件 3/5</span>
              <Radio size={15} style={{ color: pieceDone[2] ? 'var(--dt-ok)' : 'var(--dt-accent)', flexShrink: 0 }} />
              <span className="ps-card-title">关掉 AI 软件偷偷上报数据</span>
              <span className={`ps-badge is-${telemetryBadge.tone}`}>{telemetryBadge.label}</span>
            </div>
            <div className="ps-btn-row">
              <button
                type="button"
                className="dt-btn"
                disabled={isBusy}
                onClick={onPreviewHardening}
              >
                先看要改什么
              </button>
              <button
                type="button"
                className="dt-btn-primary"
                disabled={!backendConnected || isBusy}
                onClick={onApplyHardening}
              >
                {busyKey === 'telemetry' ? '关闭中…' : '一键关闭上报'}
              </button>
            </div>
          </div>

          <p className="ps-muted-text">
            关闭 Codex 与 Claude Code 默认开启的使用统计与日志回传，不影响正常写代码，修改前自动备份。
          </p>

          {preview && preview.items.length > 0 && (
            <div className="ps-preview-stack">
              {preview.items.map((item) => (
                <div key={item.targetPath} className="ps-preview-box">
                  <div className="ps-preview-head">
                    <strong>{item.agent}</strong>
                    <span className="dt-tag">{item.reversible ? '自动备份 · 可撤销' : '需手动恢复'}</span>
                  </div>
                  <span className="dt-row-mono">{item.targetPath}</span>
                  <pre className="dt-code">{item.changes.join('\n')}</pre>
                </div>
              ))}
            </div>
          )}

          <details className="ps-details">
            <summary className="ps-details-summary">查看本机开关明细</summary>
            <div className="ps-details-body">
              {report?.backendConnected && report.telemetrySwitches.length > 0 ? (
                report.telemetrySwitches.map((sw) => (
                  <div key={`${sw.agent}-${sw.key}`} className="ps-detail-row">
                    <span>
                      {sw.agent} · <code>{sw.key}</code>
                    </span>
                    <span className={`ps-badge ${sw.hardened ? 'is-info' : 'is-warning'}`}>
                      {sw.hardened ? '已关闭' : '未关闭'}
                    </span>
                  </div>
                ))
              ) : (
                <div>{backendConnected ? '未检测到相关客户端配置文件。' : '连接桌面端后可查看本机配置。'}</div>
              )}
            </div>
          </details>
        </article>

        {/* Piece 4/5: MCP plugin permission audit */}
        <article className={`dt-group ps-piece-card${pieceDone[3] ? ' is-done' : ''}`}>
          <div className="ps-piece-head">
            <div className="ps-piece-head-left">
              <PieceSlotMarker activeIndex={3} done={pieceDone[3]} />
              <span className="dt-tag">组件 4/5</span>
              <PlugZap size={15} style={{ color: pieceDone[3] ? 'var(--dt-ok)' : 'var(--dt-accent)', flexShrink: 0 }} />
              <span className="ps-card-title">MCP 插件权限审计</span>
              <span className={`ps-badge is-${mcpBadge.tone}`}>{mcpBadge.label}</span>
            </div>
            <div className="ps-btn-row">
              {mcpAudit && (
                <span className="ps-card-meta">
                  已扫 {mcpAudit.scannedConfigs.length} 份配置 · {mcpAudit.totalServers} 个插件
                </span>
              )}
              <button
                type="button"
                className="dt-btn-primary"
                disabled={!backendConnected || isBusy}
                onClick={onAuditMcp}
              >
                <RefreshCw size={12} className={busyKey === 'mcp-audit' ? 'spin' : undefined} />
                <span>{busyKey === 'mcp-audit' ? '审计中…' : '重新审计 MCP'}</span>
              </button>
            </div>
          </div>

          <p className="ps-muted-text">
            {mcpAudit
              ? mcpAudit.summary
              : '只读核查各 AI 客户端里装的 MCP 插件：有没有把明文密钥写进环境变量、放行全盘目录、直接开终端权限或拉取未锁版本的远程包（绝不回显密钥值）。'}
          </p>

          {flaggedMcpServers.length > 0 && (
            <div className="ps-mcp-list">
              {flaggedMcpServers.map((srv) => (
                <div key={`${srv.client}:${srv.configPath}:${srv.serverName}`} className="ps-mcp-row">
                  <div className="ps-mcp-top">
                    <span className="dt-tag">{srv.client}</span>
                    <strong>{srv.serverName}</strong>
                    <span className={`ps-badge ${srv.riskLevel === 'high' ? 'is-risk' : 'is-warning'}`}>
                      {srv.riskLevel === 'high' ? '高风险' : '权限提醒'}
                    </span>
                  </div>
                  <div className="ps-mcp-risks">
                    {srv.risks.map((flag, idx) => (
                      <div key={`${flag.code}-${idx}`} className="ps-mcp-risk-line">
                        <span className={`ps-badge ${flag.severity === 'high' ? 'is-risk' : 'is-warning'}`}>
                          {flag.label}
                        </span>
                        <span>{flag.detail}</span>
                      </div>
                    ))}
                  </div>
                  {srv.commandSummary && (
                    <code className="dt-row-mono">{srv.commandSummary}</code>
                  )}
                </div>
              ))}
            </div>
          )}

          {cleanMcpServers.length > 0 && (
            <details className="ps-details">
              <summary className="ps-details-summary">查看未发现风险的插件（{cleanMcpServers.length}）</summary>
              <div className="ps-details-body">
                {cleanMcpServers.map((srv) => (
                  <div key={`${srv.client}:${srv.serverName}`} className="ps-detail-row">
                    <span>
                      <span className="dt-tag" style={{ marginRight: 6 }}>{srv.client}</span>
                      {srv.serverName}
                    </span>
                    <span className="ps-badge is-safe">低风险</span>
                  </div>
                ))}
              </div>
            </details>
          )}
        </article>

        {/* Piece 5/5: Per-account simulated software device fingerprint */}
        <article className={`dt-group ps-piece-card${pieceDone[4] ? ' is-done' : ''}`}>
          <div className="ps-piece-head">
            <div className="ps-piece-head-left">
              <PieceSlotMarker activeIndex={4} done={pieceDone[4]} />
              <span className="dt-tag">组件 5/5</span>
              <Fingerprint size={15} style={{ color: pieceDone[4] ? 'var(--dt-ok)' : 'var(--dt-accent)', flexShrink: 0 }} />
              <span className="ps-card-title">账号模拟设备指纹（不传真机标识）</span>
              <span className={`ps-badge is-${fpBadge.tone}`}>{fpBadge.label}</span>
            </div>
            <div className="ps-btn-row">
              <select
                className="dt-select"
                aria-label="选择要配置模拟指纹的账号"
                value={`${activeFpAccount.platformId}:${activeFpAccount.accountId}`}
                onChange={(e) => setSelectedFpKey(e.target.value)}
              >
                {effectiveAccounts.map((acc) => {
                  const k = `${acc.platformId}:${acc.accountId}`;
                  return (
                    <option key={k} value={k}>
                      {maskAccountLabel(acc.label)}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          <p className="ps-muted-text">
            给每个 AI 账号分配一套独立的空白 / 随机软件级设备 ID（<code>installation_id</code>、<code>machineId</code>、<code>devDeviceId</code>、<code>sqmId</code>），防止多账号共用同一真机软件指纹上传云端。
          </p>

          {activeFpProfile ? (
            <div className="ps-fp-grid">
              <div className="ps-fp-item">
                <span className="ps-card-meta">Codex installation_id</span>
                <code className="dt-row-mono">{activeFpProfile.installationIdMasked}</code>
              </div>
              <div className="ps-fp-item">
                <span className="ps-card-meta">telemetry.machineId</span>
                <code className="dt-row-mono">{activeFpProfile.machineIdMasked}</code>
              </div>
              <div className="ps-fp-item">
                <span className="ps-card-meta">telemetry.devDeviceId</span>
                <code className="dt-row-mono">{activeFpProfile.devDeviceIdMasked}</code>
              </div>
              <div className="ps-fp-item">
                <span className="ps-card-meta">telemetry.sqmId</span>
                <code className="dt-row-mono">{activeFpProfile.sqmIdMasked}</code>
              </div>
            </div>
          ) : (
            <div className="ps-inline-tip">
              <span>当前账号尚未生成模拟设备指纹。点下方「生成 / 换新模拟指纹」即可创建一套全新随机 ID。</span>
            </div>
          )}

          <div className="ps-btn-row">
            <button
              type="button"
              className="dt-btn"
              disabled={!backendConnected || isBusy}
              onClick={() => onGenerateFingerprint(activeFpAccount)}
            >
              {busyKey === 'fp-gen' ? '生成中…' : activeFpProfile ? '换新模拟指纹' : '生成模拟指纹'}
            </button>
            <button
              type="button"
              className="dt-btn-primary"
              disabled={!backendConnected || !activeFpProfile || isBusy}
              onClick={() => onApplyFingerprint(activeFpAccount)}
            >
              {busyKey === 'fp-apply' ? '应用中…' : '应用到当前客户端'}
            </button>
            <button
              type="button"
              className="dt-btn"
              disabled={!backendConnected || isBusy}
              onClick={onExportSandbox}
            >
              <Box size={13} />
              <span>{busyKey === 'fp-wsb' ? '导出中…' : '导出隔离沙盒 (.wsb)'}</span>
            </button>
            {activeFpProfile?.lastAppliedAt && (
              <span className="ps-card-meta">
                上次应用：{new Date(activeFpProfile.lastAppliedAt * 1000).toLocaleString()}
              </span>
            )}
          </div>

          {lastSandboxExport && (
            <div className="ps-inline-feedback is-safe" role="status">
              <CircleCheck size={14} />
              <span>
                已导出隔离沙盒配置：<code>{lastSandboxExport.wsbPath}</code>
              </span>
            </div>
          )}

          <details className="ps-details">
            <summary className="ps-details-summary">为什么不直接改 Windows 注册表 MachineGuid 和物理 MAC？</summary>
            <div className="ps-details-body">
              <div>• 直接改宿主机 <code>HKLM\...\Cryptography\MachineGuid</code> 会影响系统激活、部分加密软件和本地授权。</div>
              <div>• 直接改物理网卡驱动 MAC 容易导致断网、触发公司内网准入或杀毒软件告警。</div>
              <div>• 这里采用<strong>双层安全方案</strong>：① 应用层独立模拟软件 ID（自动备份，随时可在「操作记录」一键撤销）；② 需要真正全新的系统级 MachineGuid + 虚拟网卡时，双击导出的 <code>.wsb</code> 在 Windows Sandbox 里运行。</div>
            </div>
          </details>
        </article>
      </section>
    </div>
  );
}
