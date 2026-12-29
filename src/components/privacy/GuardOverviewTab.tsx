import { AlertTriangle, ChevronRight, CircleCheck, ShieldAlert, ShieldCheck, ShieldPlus, SlidersHorizontal } from 'lucide-react';
import {
  CAPABILITY_STATUS_META,
  type CapabilityStatus,
} from '../../services/privacyStatusModel';
import type { PrivacyAuditReport } from '../../services/privacyShieldService';
import type { ProtectionMode } from '../../stores/useSelfPrivacyStore';
import type { PrivacyAuditEvent } from '../../stores/usePrivacyAuditStore';
import { Eli5Tip } from '../common/Eli5Tip';

export type PrivacyTabId =
  | 'overview'
  | 'dlp'
  | 'file'
  | 'network'
  | 'telemetry'
  | 'env'
  | 'audit'
  | 'self';

export interface PriorityRiskItem {
  id: string;
  severity: 'risk' | 'warning';
  title: string;
  summary: string;
  evidence: string;
  impact: string;
  targetTab: PrivacyTabId;
  actionLabel: string;
  canPreviewFix?: boolean;
}

interface GuardOverviewTabProps {
  report: PrivacyAuditReport | null;
  mode: ProtectionMode;
  onChangeMode: (mode: ProtectionMode) => void;
  highRiskCount: number;
  pendingCount: number;
  verifiedCount: number;
  unverifiedCount: number;
  risks: PriorityRiskItem[];
  moduleStatuses: Array<{
    tab: PrivacyTabId;
    label: string;
    status: CapabilityStatus;
  }>;
  events: PrivacyAuditEvent[];
  onSelectTab: (tab: PrivacyTabId) => void;
  onPreviewFix: () => void;
}

const MODE_OPTIONS: Array<{
  id: ProtectionMode;
  title: string;
  badge?: string;
  desc: string;
  detail: string;
  effective: string;
  restartNeeded: string;
  unsupported: string;
  pendingVerify: string;
}> = [
  {
    id: 'standard',
    title: '标准保护',
    badge: '推荐',
    desc: '适合日常开发，优先保证正常功能。',
    detail: '开启本地敏感识别、可选遥测关闭配置、敏感文件检查与中性出口提示。',
    effective: '本地 DLP 手动脱敏、松松自身隐私授权',
    restartNeeded: 'Codex/Claude 遥测配置写入后需重启客户端',
    unsupported: '发送前自动拦截 Hook（尚未实现）',
    pendingVerify: '客户端实际出站连接、DNS 路径',
  },
  {
    id: 'enhanced',
    title: '增强保护',
    desc: '适合公司项目与包含敏感数据的工作。',
    detail: '将数据库连接串/环境变量/Git 凭据提升至默认阻止，个人信息提升为确认后处理。',
    effective: '本地 DLP 严格 4 级策略、默认阻止凭据',
    restartNeeded: '官方遥测/OTLP 关闭配置写入后需重启',
    unsupported: 'OS 强制沙箱隔离、实时进程外联拦截（尚未实现）',
    pendingVerify: '代理失效保护、文件工具硬拒绝实测',
  },
  {
    id: 'custom',
    title: '自定义保护',
    desc: '适合多账号、专业用户及特殊开发环境。',
    detail: '按实际客户端能力逐项调整网络策略与 8 类 DLP 处理方式。',
    effective: '以你在各模块中的实际配置为准',
    restartNeeded: '涉及环境变量/配置文件改动需重启对应客户端',
    unsupported: 'Claude Code SOCKS5 代理（官方不支持）',
    pendingVerify: '所有尚未观测真实连接的策略项',
  },
];

export function GuardOverviewTab({
  report,
  mode,
  onChangeMode,
  highRiskCount,
  pendingCount,
  verifiedCount,
  unverifiedCount,
  risks,
  moduleStatuses,
  events,
  onSelectTab,
  onPreviewFix,
}: GuardOverviewTabProps) {
  const cutoff30d = Date.now() - 30 * 86_400_000;
  const recent30d = events.filter((e) => e.timestamp >= cutoff30d);
  const dlpChecks30d = recent30d.filter((e) => e.module === 'dlp').length;
  const fixes30d = recent30d.filter((e) => e.module === 'telemetry' || e.module === 'file').length;
  const netEvents30d = recent30d.filter((e) => e.module === 'network').length;

  const activeModeMeta = MODE_OPTIONS.find((m) => m.id === mode) ?? MODE_OPTIONS[0];

  return (
    <div className="ps-stack">
      {/* Honest Top Summary Banner (NO 0-100 Score!) */}
      <section className={`dt-group ps-summary-banner${highRiskCount > 0 ? ' is-risk' : ''}`}>
        <div className="ps-summary-head">
          <div className="ps-summary-title-wrap">
            {highRiskCount > 0 ? (
              <ShieldAlert size={22} style={{ color: 'var(--dt-err)', flexShrink: 0 }} />
            ) : (
              <AlertTriangle size={22} style={{ color: 'var(--dt-warn)', flexShrink: 0 }} />
            )}
            <div>
              <h2 className="ps-summary-title">
                {highRiskCount > 0
                  ? `发现 ${highRiskCount} 项重要隐私风险`
                  : report?.backendConnected
                    ? '当前未发现高风险配置冲突，部分防护待验证'
                    : '未连接桌面后端，部分本机项尚未检查'}
              </h2>
              <p className="ps-summary-sub">
                已取消百分制综合分：单条严重凭据泄露足以抵消大量常规设置；未验证与尚未实现项均如实标注。
              </p>
            </div>
          </div>
          <Eli5Tip text="只有当前适用的必要保护项全部经过实测验证，顶部才会显示绿色「保护就绪」。" />
        </div>

        <div className="ps-count-grid">
          <div className="ps-count-cell">
            <strong style={{ color: highRiskCount > 0 ? 'var(--dt-err)' : 'var(--dt-fg)' }}>{highRiskCount}</strong>
            <span>高风险</span>
          </div>
          <div className="ps-count-cell">
            <strong style={{ color: pendingCount > 0 ? 'var(--dt-warn)' : 'var(--dt-fg)' }}>{pendingCount}</strong>
            <span>需优化 / 待处理</span>
          </div>
          <div className="ps-count-cell">
            <strong style={{ color: verifiedCount > 0 ? 'var(--dt-ok)' : 'var(--dt-fg-3)' }}>{verifiedCount}</strong>
            <span>已验证</span>
          </div>
          <div className="ps-count-cell">
            <strong style={{ color: 'var(--dt-fg-2)' }}>{unverifiedCount}</strong>
            <span>未验证 / 待实现</span>
          </div>
        </div>
      </section>

      {/* 3-Tier Protection Mode Selector (Honest Breakdown!) */}
      <section className="dt-group ps-card">
        <div className="ps-card-head">
          <span className="ps-card-title">选择隐私保护模式</span>
          <span className="ps-card-meta">切换模式不会直接宣称“全部生效”，以下为真实生效清单</span>
        </div>

        <div className="ps-mode-grid">
          {MODE_OPTIONS.map((opt) => {
            const active = mode === opt.id;
            const icon =
              opt.id === 'standard' ? (
                <ShieldCheck size={16} />
              ) : opt.id === 'enhanced' ? (
                <ShieldPlus size={16} />
              ) : (
                <SlidersHorizontal size={16} />
              );
            return (
              <button
                key={opt.id}
                type="button"
                className={`ps-mode-card${active ? ' is-active' : ''}`}
                onClick={() => onChangeMode(opt.id)}
              >
                <div className="ps-mode-top">
                  <span className="ps-mode-icon">{icon}</span>
                  <strong>{opt.title}</strong>
                  {opt.badge && <span className="ps-badge is-safe">{opt.badge}</span>}
                  {active && <CircleCheck size={14} className="ps-mode-check" />}
                </div>
                <span className="ps-mode-desc">{opt.desc}</span>
                <span className="ps-mode-detail">{opt.detail}</span>
              </button>
            );
          })}
        </div>

        <div className="ps-mode-breakdown">
          <div><b style={{ color: 'var(--dt-ok)' }}>实际生效：</b>{activeModeMeta.effective}</div>
          <div><b style={{ color: 'var(--dt-warn)' }}>需重启客户端：</b>{activeModeMeta.restartNeeded}</div>
          <div><b style={{ color: 'var(--dt-err)' }}>不支持 / 未实现：</b>{activeModeMeta.unsupported}</div>
          <div><b style={{ color: 'var(--dt-fg-2)' }}>待验证：</b>{activeModeMeta.pendingVerify}</div>
        </div>
      </section>

      {/* Priority Risk List + Module Status List */}
      <section className="ps-two-col">
        <div className="dt-group ps-card">
          <div className="ps-card-head">
            <span className="ps-card-title">优先处理（{risks.length}）</span>
            <span className="ps-card-meta">发现 → 证据 → 预览 → 修复 → 验证</span>
          </div>
          {risks.length > 0 ? (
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
                  <div className="ps-risk-meta">证据：{risk.evidence}</div>
                  <div className="ps-risk-actions">
                    <button
                      type="button"
                      className="dt-btn-ghost"
                      onClick={() => onSelectTab(risk.targetTab)}
                    >
                      查看详情
                    </button>
                    {risk.canPreviewFix ? (
                      <button type="button" className="dt-btn-primary" onClick={onPreviewFix}>
                        预览修复方案 →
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
          ) : (
            <p className="ps-muted-text">当前没有发现已触发的配置风险；请继续核查「未验证」与「尚未实现」项。</p>
          )}
        </div>

        <div className="ps-stack" style={{ gap: 14 }}>
          <div className="dt-group">
            <div className="ps-card-head ps-pad-head">
              <span className="ps-card-title">各项防护状态</span>
            </div>
            <div className="ps-status-rows">
              {moduleStatuses.map((item) => {
                const meta = CAPABILITY_STATUS_META[item.status];
                return (
                  <button
                    key={item.tab}
                    type="button"
                    className="ps-status-row"
                    onClick={() => onSelectTab(item.tab)}
                  >
                    <span>{item.label}</span>
                    <span className={`ps-badge is-${meta.tone}`}>{meta.label}</span>
                    <ChevronRight size={13} style={{ color: 'var(--dt-fg-3)' }} />
                  </button>
                );
              })}
            </div>
          </div>

          <div className="dt-group ps-card">
            <div className="ps-card-head">
              <span className="ps-card-title">近 30 天本地审计记录</span>
              <span className="ps-card-meta">真实记录 · 零伪造计数</span>
            </div>
            <div className="ps-count-grid" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
              <div className="ps-count-cell">
                <strong>{dlpChecks30d}</strong>
                <span>DLP 检测演练</span>
              </div>
              <div className="ps-count-cell">
                <strong>{fixes30d}</strong>
                <span>配置修复操作</span>
              </div>
              <div className="ps-count-cell">
                <strong>{netEvents30d}</strong>
                <span>网络策略变更</span>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
