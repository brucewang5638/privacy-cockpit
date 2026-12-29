import { KeyRound } from 'lucide-react';
import type { PrivacyAuditReport } from '../../services/privacyShieldService';
import { maskDeviceId } from '../../stores/useAccountPrivacyStore';
import { Eli5Tip } from '../common/Eli5Tip';

interface AccountEnvTabProps {
  report: PrivacyAuditReport | null;
}

export function AccountEnvTab({ report }: AccountEnvTabProps) {
  const env = report?.environment;
  const localIds = report?.localIds ?? [];

  return (
    <div className="ps-stack">
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <div className="ps-card-head-left">
            <KeyRound size={15} style={{ color: 'var(--dt-accent)' }} />
            <span className="ps-card-title">账号凭据与安全边界</span>
          </div>
          <span className="ps-badge is-warning">待加固（P0）</span>
        </div>

        <div className="dt-row">
          <div className="dt-row-info">
            <span className="dt-row-label">凭据安全存储</span>
            <span className="dt-row-desc">
              OWASP 建议避免将敏感凭据明文存入 localStorage；Windows 桌面端 P0 路线计划接入系统作用域 DPAPI。
            </span>
          </div>
          <span className="ps-badge is-muted">尚未实现</span>
        </div>

        <div className="dt-row">
          <div className="dt-row-info">
            <span className="dt-row-label">Git 身份与远程地址凭据检查</span>
            <span className="dt-row-desc">
              {report?.backendConnected
                ? report.workspace.gitRemoteHasRisk
                  ? '检测到远程地址可能含认证凭据，建议改用 SSH 或系统凭据管理器。'
                  : '未在当前工作区检测到含明文密码的 Git 远程地址。'
                : '未连接桌面后端，无法检查本地 Git 配置。'}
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
              ? '尚未检查'
              : report.workspace.gitRemoteHasRisk
                ? '存在风险'
                : '未发现风险'}
          </span>
        </div>

        <div className="dt-row">
          <div className="dt-row-info">
            <span className="dt-row-label">MCP 与外部插件权限审计</span>
            <span className="dt-row-desc">用于核查每个 MCP 服务可访问的目录与环境变量范围。</span>
          </div>
          <span className="ps-badge is-muted">尚未实现</span>
        </div>
      </section>

      {/* Process Environment */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">进程级隐私环境变量</span>
          <span className="ps-badge is-muted">
            {report?.backendConnected ? `${env?.os} / ${env?.arch}` : '未连接桌面后端'}
          </span>
        </div>
        {report?.backendConnected && env ? (
          <div className="dt-row">
            <div className="dt-row-info">
              <span className="dt-row-label">基础遥测环境变量</span>
              <span className="dt-row-desc">当前检测到敏感特征环境变量 {env.sensitiveEnvKeyCount} 项。</span>
            </div>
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
          </div>
        ) : (
          <div className="dt-row dt-row-note">
            <span>浏览器预览模式下无法读取本机进程环境变量。</span>
          </div>
        )}
      </section>

      {/* Read-Only Device & Software ID Audit (NO Rotation!) */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <div className="ps-card-head-left">
            <span className="ps-card-title">设备与客户端标识（只读审计）</span>
            <Eli5Tip text="根据安全工程评审，已移除自动轮换 installation_id 功能；不伪造设备指纹，仅做只读脱敏展示。" />
          </div>
          <span className="ps-badge is-muted">只读</span>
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
            <span>
              {report?.backendConnected
                ? '未检测到可读的软件级本地标识。'
                : '未连接桌面后端，无法读取本机标识文件。'}
            </span>
          </div>
        )}

        <div className="dt-row dt-row-note">
          <span>
            <strong style={{ color: 'var(--dt-fg-2)' }}>硬件标识红线：</strong>
            绝不修改 Windows 注册表 MachineGuid、物理网卡 MAC 地址或 TLS 指纹。高敏感隔离场景请使用 Windows Sandbox / 虚拟机 / WSL2。
          </span>
        </div>
      </section>
    </div>
  );
}
