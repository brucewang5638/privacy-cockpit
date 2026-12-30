import { displayError } from '../../utils/displayError';
import { RotateCcw, Trash2 } from 'lucide-react';
import { CAPABILITY_STATUS_META } from '../../services/privacyStatusModel';
import {
  isTauriRuntime,
  rollbackPrivacyBackup,
  type PlatformCapabilityProfile,
  type PrivacyAuditReport,
} from '../../services/privacyShieldService';
import { usePrivacyAuditStore } from '../../stores/usePrivacyAuditStore';
import { maskDeviceId } from '../../stores/useAccountPrivacyStore';

interface PrivacyAdvancedTabProps {
  report: PrivacyAuditReport | null;
  capabilities: PlatformCapabilityProfile[];
  onNotice: (text: string, error?: boolean) => void;
}

const MODULE_LABELS: Record<string, string> = {
  overview: '清单',
  dlp: '防泄密',
  file: '文件',
  network: '出口',
  telemetry: '上报',
  env: '环境',
  self: '自身',
  mcp: 'MCP',
  fingerprint: '指纹',
};

export function PrivacyAdvancedTab({
  report,
  capabilities,
  onNotice,
}: PrivacyAdvancedTabProps) {
  const events = usePrivacyAuditStore((s) => s.events);
  const markReverted = usePrivacyAuditStore((s) => s.markReverted);
  const clearEvents = usePrivacyAuditStore((s) => s.clearEvents);
  const addEvent = usePrivacyAuditStore((s) => s.addEvent);

  const handleRollback = async (id: string, backupPath: string, targetPath: string) => {
    try {
      await rollbackPrivacyBackup(backupPath, targetPath);
      markReverted(id);
      addEvent({
        module: 'telemetry',
        action: '撤销之前的配置修改',
        resultStatus: 'configured',
        summary: `已从备份恢复：${targetPath}`,
        targetPath,
      });
      onNotice(`已撤销并恢复：${targetPath}`);
    } catch (err) {
      onNotice(displayError(err), true);
    }
  };

  const env = report?.environment;
  const localIds = report?.localIds ?? [];

  return (
    <div className="ps-stack">
      {/* 1. Operation History & One-Click Rollback */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <div className="ps-card-head-left">
            <span className="ps-card-title">操作记录与一键撤销（{events.length}）</span>
          </div>
          <div className="ps-btn-row">
            <span className="ps-card-meta">只保存脱敏后的操作摘要，绝不记录密码或聊天原文。</span>
            {events.length > 0 && (
              <button type="button" className="dt-btn-ghost" onClick={clearEvents}>
                <Trash2 size={12} />
                <span>清空记录</span>
              </button>
            )}
          </div>
        </div>

        {events.length > 0 ? (
          <div className="ps-audit-list">
            {events.map((ev) => {
              const meta = CAPABILITY_STATUS_META[ev.resultStatus];
              const canRollback =
                Boolean(ev.backupPath && ev.targetPath) && !ev.reverted && isTauriRuntime();
              return (
                <div key={ev.id} className="dt-row">
                  <div className="dt-row-info">
                    <span className="dt-row-label" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span className="dt-tag">{MODULE_LABELS[ev.module] ?? ev.module}</span>
                      <span>{ev.action}</span>
                      <span className={`ps-badge is-${meta.tone}`}>{meta.label}</span>
                      {ev.reverted && <span className="ps-badge is-muted">已撤销</span>}
                    </span>
                    <span className="dt-row-desc">{ev.summary}</span>
                    <span className="dt-row-mono">
                      {new Date(ev.timestamp).toLocaleString()}
                      {ev.targetPath ? ` · ${ev.targetPath}` : ''}
                    </span>
                  </div>
                  {canRollback && (
                    <button
                      type="button"
                      className="dt-btn"
                      onClick={() => void handleRollback(ev.id, ev.backupPath!, ev.targetPath!)}
                    >
                      <RotateCcw size={12} />
                      <span>一键撤销</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="dt-row dt-row-note">
            <span>还没有操作记录。当你安装门卫、锁住文件、调整规则或关闭上报后，这里会自动记下来，方便随时撤销。</span>
          </div>
        )}
      </section>

      {/* 2. Collapsible Technical Details for AI Clients */}
      <details className="dt-group ps-details">
        <summary className="ps-details-summary ps-details-summary-bar">
          <span>各 AI 平台能力覆盖清单</span>
        </summary>
        <div className="ps-details-body" style={{ padding: 0 }}>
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
      </details>

      <details className="dt-group ps-details">
        <summary className="ps-details-summary ps-details-summary-bar">
          <span>本机环境、Git 凭据与只读设备标识</span>
        </summary>
        <div className="ps-details-body" style={{ padding: 0 }}>
          <div className="dt-row">
            <div className="dt-row-info">
              <span className="dt-row-label">系统与进程隐私开关</span>
              <span className="dt-row-desc">
                {report?.backendConnected && env
                  ? `${env.os} / ${env.arch} · 检测到含敏感词的环境变量名 ${env.sensitiveEnvKeyCount} 个`
                  : '连接桌面端后可读取本机环境信息。'}
              </span>
            </div>
            {report?.backendConnected && env && (
              <div className="ps-env-list">
                {[
                  { name: 'DO_NOT_TRACK', on: env.doNotTrack },
                  { name: 'OTEL_SDK_DISABLED', on: env.otelDisabled },
                  { name: 'DISABLE_TELEMETRY', on: env.disableTelemetry },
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

          <div className="dt-row">
            <div className="dt-row-info">
              <span className="dt-row-label">Git 远程地址凭据检查</span>
              <span className="dt-row-desc">
                {report?.backendConnected
                  ? report.workspace.gitRemoteHasRisk
                    ? '远程地址里疑似带有账号密码或令牌，建议改用 SSH 或系统凭据管理器。'
                    : '当前工作区未发现明文密码写进 Git 地址。'
                  : '未连接桌面端，暂无法检查。'}
              </span>
            </div>
            <span
              className={`ps-badge ${
                !report?.backendConnected
                  ? 'is-muted'
                  : report.workspace.gitRemoteHasRisk
                    ? 'is-risk'
                    : 'is-info'
              }`}
            >
              {!report?.backendConnected
                ? '未检查'
                : report.workspace.gitRemoteHasRisk
                  ? '存在风险'
                  : '未发现风险'}
            </span>
          </div>

          {localIds.length > 0 ? (
            localIds.map((item) => (
              <div className="dt-row" key={item.id}>
                <div className="dt-row-info">
                  <span className="dt-row-label">{item.agent} · {item.label}</span>
                  <span className="dt-row-mono">
                    {maskDeviceId(item.maskedValue || '')} · {item.path}
                  </span>
                </div>
                <span className="ps-badge is-muted">只读展示</span>
              </div>
            ))
          ) : (
            <div className="dt-row dt-row-note">
              <span>{report?.backendConnected ? '未检测到可读的软件标识文件。' : '连接桌面端后可只读查看软件标识（绝不伪造或修改）。'}</span>
            </div>
          )}
        </div>
      </details>

      <details className="dt-group ps-details">
        <summary className="ps-details-summary ps-details-summary-bar">
          <span>安全红线与能力边界说明</span>
        </summary>
        <div className="ps-details-body" style={{ padding: 0 }}>
          {[
            {
              title: '绝不篡改宿主机系统硬件标识',
              desc: '永不修改 Windows 注册表 MachineGuid 或物理网卡驱动 MAC。松松仅提供应用层「模拟软件指纹」（可备份撤销），以及 Windows Sandbox (.wsb) 方案用于获得全新系统级 MachineGuid 与虚拟网卡。',
              badge: '安全红线',
              tone: 'safe',
            },
            {
              title: '无驱动进程级 TCP 外联观测',
              desc: '已接入「上网出口 → 网络防漏体检」：只读关联 Windows TCP 连接表与 AI 进程 PID，不安装内核驱动、不拆包 TLS 内容。',
              badge: '已接入',
              tone: 'info',
            },
            {
              title: '断网断流拦截自检与 DNS 路径核验',
              desc: '已接入「上网出口 → 网络防漏体检」：实测代理端口关闭时不静默回退直连，并核验 Fake-IP 与加密 DoH 可达性。',
              badge: '已接入',
              tone: 'info',
            },
            {
              title: 'MCP 插件权限只读审计',
              desc: '已接入「防护清单 → 组件 4/5」：扫描各 AI 客户端 MCP 配置中的明文环境变量密钥、过宽目录、终端执行与未锁版本远程拉取，绝不回显密钥值。',
              badge: '已接入',
              tone: 'info',
            },
          ].map((row) => (
            <div className="dt-row" key={row.title}>
              <div className="dt-row-info">
                <span className="dt-row-label">{row.title}</span>
                <span className="dt-row-desc">{row.desc}</span>
              </div>
              <span className={`ps-badge is-${row.tone}`}>{row.badge}</span>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
