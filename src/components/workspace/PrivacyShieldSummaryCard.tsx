import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { Page } from '../../types/navigation';
import { scanPrivacyAudit, type PrivacyAuditReport } from '../../services/privacyShieldService';
import '../../pages/PrivacyShieldPage.css';

export function PrivacyShieldSummaryCard({ onNavigate }: { onNavigate: (page: Page) => void }) {
  const [report, setReport] = useState<PrivacyAuditReport | null>(null);

  useEffect(() => {
    let active = true;
    void scanPrivacyAudit()
      .then((res) => {
        if (active) setReport(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const highRisk = report?.dimensions.filter((d) => d.status === 'risk').length ?? 0;
  const hardened = report?.telemetrySwitches.filter((s) => s.hardened).length ?? 0;
  const total = report?.telemetrySwitches.length ?? 0;
  const state = !report?.backendConnected ? undefined : highRisk > 0 ? 'risk' : 'warning';
  const statusText = !report
    ? '检测中'
    : !report.backendConnected
      ? '尚未检查'
      : highRisk > 0
        ? `${highRisk} 项高风险`
        : '待验证';

  return (
    <div className="ps-status-strip" role="region" aria-label="隐私防护状态">
      <div className="ps-status-strip-left">
        <span className="dt-status" data-state={state}>
          <span className="dt-dot" aria-hidden="true" />
        </span>
        <span className="ps-status-strip-title">隐私防护</span>
        <span className="ps-status-strip-meta">
          <strong>{statusText}</strong>
          <span className="ps-dot-sep">·</span>
          <span>{report?.backendConnected ? (report.proxyEnabled ? '代理已配置' : '直连') : '未连桌面端'}</span>
          <span className="ps-dot-sep">·</span>
          <span>遥测配置 {report?.backendConnected ? `${hardened}/${total}` : '—'}</span>
        </span>
      </div>
      <button type="button" className="dt-btn" onClick={() => onNavigate('privacy-shield')}>
        <span>管理防护</span>
        <ChevronRight size={13} aria-hidden="true" />
      </button>
    </div>
  );
}
