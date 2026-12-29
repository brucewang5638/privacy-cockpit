import { RotateCcw, Trash2 } from 'lucide-react';
import { CAPABILITY_STATUS_META } from '../../services/privacyStatusModel';
import { isTauriRuntime, rollbackPrivacyBackup } from '../../services/privacyShieldService';
import { usePrivacyAuditStore } from '../../stores/usePrivacyAuditStore';

interface AuditEventsTabProps {
  onNotice: (text: string, error?: boolean) => void;
}

const MODULE_LABELS: Record<string, string> = {
  overview: '概览',
  dlp: '敏感防泄露',
  file: '文件权限',
  network: '网络出站',
  telemetry: '遥测配置',
  env: '运行环境',
  self: '自身隐私',
};

export function AuditEventsTab({ onNotice }: AuditEventsTabProps) {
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
        action: '回滚配置文件备份',
        resultStatus: 'configured',
        summary: `已从备份恢复：${targetPath}`,
        targetPath,
      });
      onNotice(`已回滚恢复：${targetPath}`);
    } catch (err) {
      onNotice(String(err), true);
    }
  };

  return (
    <div className="ps-stack">
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <span className="ps-card-title">隐私事件审计记录（{events.length}）</span>
          <div className="ps-btn-row">
            <span className="ps-card-meta">仅记录脱敏操作结果，绝不留存敏感原文</span>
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
                      {ev.reverted && <span className="ps-badge is-muted">已回滚</span>}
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
                      <span>回滚</span>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="dt-row dt-row-note">
            <span>暂无审计事件；当你执行 DLP 检测、修改网络策略、写入遥测配置或更改授权时，此处会自动记录脱敏摘要。</span>
          </div>
        )}
      </section>
    </div>
  );
}
