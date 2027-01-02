import { CheckCircle2 } from 'lucide-react';
import type { MigrationItemResult, VaultMigrationReport } from '../../services/vault/vaultTypes';

const importStatusLabel: Record<MigrationItemResult['status'], string> = {
  succeeded: '已导入', existing: '已存在', needs_auth: '需授权', failed: '导入失败',
};

interface ReportProps {
  report: VaultMigrationReport;
  onContinue?: () => void;
  onClose: () => void;
}

export function VaultImportReport({ report, onContinue, onClose }: ReportProps) {
  return (
    <div className="ss-mig-report">
      <div className="ss-mig-report-head">
        <CheckCircle2 size={20} className="is-ok-icon" />
        <strong>导入完成</strong>
      </div>
      <div className="ss-mig-kpis">
        <div>
          <strong className="is-ok-text">{report.succeeded}</strong>
          <span>成功</span>
        </div>
        <div>
          <strong>{report.existing}</strong>
          <span>已存在</span>
        </div>
        <div>
          <strong className="is-warn-text">{report.needsAuth}</strong>
          <span>需授权</span>
        </div>
        <div>
          <strong className="is-err-text">{report.failed}</strong>
          <span>失败</span>
        </div>
      </div>
      <div className="ss-mig-list">
        {report.items.map((it, idx) => (
          <div key={`${it.id}-${idx}`} className="ss-mig-item">
            <div className="ss-mig-item-main">
              <div className="ss-mig-item-top">
                <strong>{it.name}</strong>
                <span className="dt-tag">{it.kind === 'provider' ? '供应商' : '账号'}</span>
                <span className="dt-tag">{importStatusLabel[it.status]}</span>
              </div>
              <div className="ss-mig-item-sub">{it.message}</div>
            </div>
          </div>
        ))}
      </div>
      <div className="dt-modal-foot">
        {onContinue && (
          <button type="button" className="dt-btn" onClick={onContinue}>
            继续添加
          </button>
        )}
        <button type="button" className="dt-btn-primary" onClick={onClose}>
          完成
        </button>
      </div>
    </div>
  );
}
