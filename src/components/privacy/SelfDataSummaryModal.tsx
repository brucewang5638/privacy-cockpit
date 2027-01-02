import { useEffect } from 'react';
import { ArrowRight, Database, Eye, ShieldCheck, X } from 'lucide-react';
import { useSelfPrivacyStore } from '../../stores/privacy/useSelfPrivacyStore';
import type { BackupRetentionSummary } from '../../services/privacyShieldService';

interface SelfDataSummaryModalProps {
  open: boolean;
  backupSummary: BackupRetentionSummary | null;
  onClose: () => void;
  onOpenSettings: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SelfDataSummaryModal({
  open,
  backupSummary,
  onClose,
  onOpenSettings,
}: SelfDataSummaryModalProps) {
  const basicUsageStatsEnabled = useSelfPrivacyStore((s) => s.basicUsageStatsEnabled);
  const localSemanticAnalysisEnabled = useSelfPrivacyStore((s) => s.localSemanticAnalysisEnabled);
  const retentionDays = useSelfPrivacyStore((s) => s.retentionDays);
  const syncFingerprintOnSwitch = useSelfPrivacyStore((s) => s.syncFingerprintOnAccountSwitch);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open]);

  if (!open) return null;

  return (
    <div
      className="dt-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="松松看了什么与自身数据"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="dt-modal is-lg ps-scope-modal">
        <div className="dt-modal-head">
          <div className="ps-card-head-left">
            <Eye size={16} aria-hidden="true" />
            <span className="ps-card-title">松松看了什么（松松自身数据说明）</span>
          </div>
          <button
            type="button"
            className="dt-btn-ghost dt-btn-icon"
            aria-label="关闭"
            onClick={onClose}
          >
            <X size={15} />
          </button>
        </div>

        <div className="dt-modal-body ps-scope-modal-body">
          <div className="ps-detail-card">
            <div className="ps-card-head-left">
              <ShieldCheck size={14} aria-hidden="true" />
              <strong>只读本机设置，绝不上传原文</strong>
            </div>
            <p className="ps-muted-text">
              只在本机查看 AI 软件设置、插件权限和当前网络连接。
              <strong>绝不会上传你的代码、报错原文、聊天内容或粘贴到检查框的文字。</strong>
            </p>
          </div>

          <div className="ps-file-list">
            <div className="ps-file-row">
              <div className="dt-row-info">
                <span className="dt-row-label">基础使用统计（对象刻画）</span>
                <span className="dt-row-desc">你同意后，松松才会读取使用记录。</span>
              </div>
              <span className={`ps-badge ${basicUsageStatsEnabled ? 'is-info' : 'is-muted'}`}>
                {basicUsageStatsEnabled ? '已开启' : '未开启'}
              </span>
            </div>

            <div className="ps-file-row">
              <div className="dt-row-info">
                <span className="dt-row-label">本地语义分析</span>
                <span className="dt-row-desc">仅在本机执行，默认关闭。</span>
              </div>
              <span className={`ps-badge ${localSemanticAnalysisEnabled ? 'is-info' : 'is-muted'}`}>
                {localSemanticAnalysisEnabled ? '已开启' : '已关闭'}
              </span>
            </div>

            <div className="ps-file-row">
              <div className="dt-row-info">
                <span className="dt-row-label">切号时同步专属软件编号</span>
                <span className="dt-row-desc">仅影响支持的应用层软件标识，不动系统注册表与网卡。</span>
              </div>
              <span className={`ps-badge ${syncFingerprintOnSwitch ? 'is-info' : 'is-muted'}`}>
                {syncFingerprintOnSwitch ? '已开启' : '已关闭'}
              </span>
            </div>

            <div className="ps-file-row">
              <div className="dt-row-info">
                <span className="dt-row-label">受控配置备份（保留 {backupSummary?.retentionDays ?? retentionDays} 天）</span>
                <span className="dt-row-desc">
                  仅保存修改前的必要副本在松松受控目录，不在你的项目里乱建 .bak 文件。
                </span>
              </div>
              <span className="ps-badge is-muted">
                {backupSummary
                  ? `${backupSummary.backupCount} 份 · ${formatBytes(backupSummary.totalBytes)}`
                  : '暂无统计'}
              </span>
            </div>
          </div>

          <div className="ps-card-head" style={{ paddingTop: 4 }}>
            <span className="ps-card-meta" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Database size={12} aria-hidden="true" />
              <span>到「设置」可以停止统计或清理统计缓存。</span>
            </span>
            <button
              type="button"
              className="dt-btn-primary"
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
            >
              <span>打开设置</span>
              <ArrowRight size={13} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
