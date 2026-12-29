import { Radio } from 'lucide-react';
import {
  CAPABILITY_STATUS_META,
} from '../../services/privacyStatusModel';
import type {
  HardeningPreviewResult,
  PlatformCapabilityProfile,
  PrivacyAuditReport,
} from '../../services/privacyShieldService';
import { Eli5Tip } from '../common/Eli5Tip';

interface TelemetryDataTabProps {
  report: PrivacyAuditReport | null;
  capabilities: PlatformCapabilityProfile[];
  preview: HardeningPreviewResult | null;
  busy: boolean;
  onPreviewHardening: () => void;
  onApplyHardening: () => void;
}

export function TelemetryDataTab({
  report,
  capabilities,
  preview,
  busy,
  onPreviewHardening,
  onApplyHardening,
}: TelemetryDataTabProps) {
  return (
    <div className="ps-stack">
      <section className="dt-group ps-card">
        <div className="ps-card-head">
          <div className="ps-card-head-left">
            <Radio size={15} style={{ color: 'var(--dt-accent)' }} />
            <span className="ps-card-title">官方遥测与数据使用策略</span>
            <Eli5Tip text="所有配置修改前均支持预览变动并自动生成备份，可随时回滚。" />
          </div>
          <div className="ps-btn-row">
            <button type="button" className="dt-btn" onClick={onPreviewHardening}>
              预览改动
            </button>
            <button type="button" className="dt-btn-primary" disabled={busy} onClick={onApplyHardening}>
              {busy ? '写入中…' : '执行加固（自动备份）'}
            </button>
          </div>
        </div>

        <div className="ps-inline-tip">
          <span>
            <b>官方限制必读：</b>
            Codex 关闭 <code>analytics.enabled</code> 后显式 OTLP 仍可能运行，必须同步设置 <code>otel.exporter = &quot;none&quot;</code>；
            Claude Code 仅改官方 <code>~/.claude/settings.json</code>；Cursor Privacy Mode 不代表数据完全不离开本机。
          </span>
        </div>

        {preview && preview.items.length > 0 && (
          <div className="ps-preview-grid">
            {preview.items.map((item) => (
              <div key={item.targetPath} className="ps-preview-box">
                <div className="ps-preview-head">
                  <strong>{item.agent}</strong>
                  <span className="dt-tag">{item.reversible ? '自动备份 · 可回滚' : '不可回滚'}</span>
                </div>
                <span className="dt-row-mono">{item.targetPath}</span>
                <pre className="dt-code">{item.changes.join('\n')}</pre>
                <span className="ps-muted-text">{item.impactNote}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Live detected switches */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">本机遥测开关状态</span>
          <span className="ps-badge is-muted">
            {report?.backendConnected ? '桌面端扫描' : '尚未检查（需桌面后端）'}
          </span>
        </div>
        {report?.backendConnected && report.telemetrySwitches.length > 0 ? (
          report.telemetrySwitches.map((sw) => (
            <div className="dt-row" key={`${sw.agent}-${sw.key}`}>
              <div className="dt-row-info">
                <span className="dt-row-label">{sw.agent} · {sw.key}</span>
                <span className="dt-row-mono">{sw.path}</span>
              </div>
              <span className={`ps-badge ${sw.hardened ? 'is-info' : 'is-warning'}`}>
                {sw.hardened ? '已配置' : '待处理'}
              </span>
            </div>
          ))
        ) : (
          <div className="dt-row dt-row-note">
            <span>{report?.backendConnected ? '未检测到相关客户端配置文件。' : '未连接桌面后端，无法读取本机 ~/.codex 或 ~/.claude 配置文件。'}</span>
          </div>
        )}
      </section>

      {/* Platform capability coverage */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">各平台真实适配能力覆盖</span>
          <span className="ps-card-meta">优先做深 Codex / Claude Code</span>
        </div>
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
      </section>
    </div>
  );
}
