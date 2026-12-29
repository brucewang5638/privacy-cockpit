import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  HardDrive,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type {
  BackupRetentionSummary,
  PrivacyOperationRecord,
} from '../../services/privacyShieldService';

interface PrivacyHistoryTabProps {
  backendConnected: boolean;
  operations: PrivacyOperationRecord[];
  backupSummary: BackupRetentionSummary | null;
  busyKey: string | null;
  onRestoreOperation: (opId: string, targetIds?: string[], forceOverwrite?: boolean) => void;
  onCleanupBackups: (expiredOnly: boolean) => void;
  onCheckNow: () => void;
}

const OP_STATUS_META: Record<string, { label: string; tone: 'safe' | 'info' | 'warning' | 'risk' | 'muted' }> = {
  applied: { label: '已应用', tone: 'info' },
  partial_applied: { label: '部分完成', tone: 'warning' },
  restored: { label: '已恢复', tone: 'safe' },
  partial_restored: { label: '部分恢复', tone: 'warning' },
  failed: { label: '未完成', tone: 'risk' },
  readonly: { label: '只读检查', tone: 'muted' },
};

const ITEM_RESTORE_META: Record<string, { label: string; tone: 'safe' | 'info' | 'warning' | 'risk' | 'muted' }> = {
  restored: { label: '已恢复', tone: 'safe' },
  removed_created: { label: '已移除新建文件', tone: 'safe' },
  conflict_preserved: { label: '保留现状', tone: 'warning' },
  backup_missing: { label: '备份不可用', tone: 'risk' },
  failed: { label: '恢复失败', tone: 'risk' },
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function PrivacyHistoryTab({
  backendConnected,
  operations,
  backupSummary,
  busyKey,
  onRestoreOperation,
  onCleanupBackups,
  onCheckNow,
}: PrivacyHistoryTabProps) {
  const [filter, setFilter] = useState<'all' | 'apply' | 'restore' | 'readonly_check'>('all');
  const [openOpId, setOpenOpId] = useState<string | null>(null);
  const [backupPanelOpen, setBackupPanelOpen] = useState(false);

  const isBusy = busyKey !== null;

  const latestPartialRestore = useMemo(
    () => operations.find((op) => op.kind === 'restore' && op.status === 'partial_restored') ?? null,
    [operations],
  );

  const visibleOps = useMemo(() => {
    if (filter === 'all') return operations;
    return operations.filter((op) => op.kind === filter);
  }, [filter, operations]);

  const canRestoreOp = (op: PrivacyOperationRecord) => {
    if (!backendConnected || op.kind !== 'apply') return false;
    return op.items.some(
      (item) =>
        item.applyStatus === 'applied' &&
        item.restoreStatus !== 'restored' &&
        item.restoreStatus !== 'removed_created' &&
        item.restoreStatus !== 'backup_missing' &&
        (!item.existedBefore || Boolean(item.backupPath)),
    );
  };

  return (
    <div className="ps-stack">
      {/* Top Conflict Banner (PDF Page 5) */}
      {latestPartialRestore && (
        <section className="dt-group ps-hero is-warn" role="status">
          <div className="ps-hero-copy">
            <div className="ps-hero-title">{latestPartialRestore.summary}</div>
            <div className="ps-hero-desc">
              内容与上次应用后的版本不一致的文件已保留现有修改，不会被静默覆盖。
            </div>
          </div>
          <button
            type="button"
            className="dt-btn-primary"
            onClick={() => setOpenOpId(latestPartialRestore.opId)}
          >
            查看差异
          </button>
        </section>
      )}

      {/* Operations Timeline */}
      <section className="dt-group">
        <div className="ps-card-head ps-pad-head">
          <div className="ps-card-head-left">
            <span className="ps-card-title">操作与恢复（{visibleOps.length}）</span>
          </div>
          <select
            className="dt-select"
            aria-label="筛选操作类型"
            value={filter}
            onChange={(e) => setFilter(e.target.value as typeof filter)}
          >
            <option value="all">全部类型</option>
            <option value="apply">配置修改</option>
            <option value="restore">恢复操作</option>
            <option value="readonly_check">只读检查</option>
          </select>
        </div>

        {visibleOps.length === 0 ? (
          <div className="ps-empty-state">
            <div className="ps-muted-text">
              {backendConnected
                ? '还没有操作记录。修改配置时会逐文件保存独立备份，方便随时核对与恢复。'
                : '未连接桌面端，暂无法读取本机变更与备份记录。'}
            </div>
            {backendConnected && (
              <button type="button" className="dt-btn" onClick={onCheckNow}>
                <RefreshCw size={12} />
                <span>检查本机</span>
              </button>
            )}
          </div>
        ) : (
          <div className="ps-history-list">
            {visibleOps.map((op) => {
              const sMeta = OP_STATUS_META[op.status] ?? { label: op.status, tone: 'muted' as const };
              const isOpen = openOpId === op.opId;
              const restorable = canRestoreOp(op);

              return (
                <div key={op.opId} className="ps-history-group">
                  <div className="ps-history-row">
                    <button
                      type="button"
                      className="ps-history-main"
                      aria-expanded={isOpen}
                      onClick={() => setOpenOpId(isOpen ? null : op.opId)}
                    >
                      <span className="ps-history-time">
                        {new Date(op.timestamp * 1000).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      <div className="dt-row-info">
                        <span className="dt-row-label">{op.title}</span>
                        <span className="dt-row-desc">{op.summary}</span>
                      </div>
                      <span className={`ps-badge is-${sMeta.tone}`}>{sMeta.label}</span>
                      <span className="ps-overview-action">
                        <span>{op.kind === 'readonly_check' ? '看结果' : '看详情'}</span>
                        {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </span>
                    </button>

                    {restorable && (
                      <button
                        type="button"
                        className="dt-btn"
                        disabled={isBusy}
                        onClick={() => onRestoreOperation(op.opId)}
                      >
                        <RotateCcw size={12} />
                        <span>{busyKey === `restore-${op.opId}` ? '恢复中…' : '恢复此次改动'}</span>
                      </button>
                    )}
                  </div>

                  {isOpen && (
                    <div className="ps-overview-detail">
                      {op.items.length === 0 ? (
                        <div className="ps-card-meta">该记录无具体文件变更（只读操作无撤销）。</div>
                      ) : (
                        <div className="ps-file-list">
                          {op.items.map((item) => {
                            const rMeta = item.restoreStatus
                              ? ITEM_RESTORE_META[item.restoreStatus]
                              : null;
                            const badge = rMeta ?? (
                              item.applyStatus === 'applied'
                                ? { label: item.existedBefore ? '已备份修改' : '新建文件', tone: 'info' as const }
                                : item.applyStatus === 'skipped'
                                  ? { label: '无变化跳过', tone: 'muted' as const }
                                  : { label: '写入失败', tone: 'risk' as const }
                            );
                            return (
                              <div key={`${op.opId}:${item.targetId}`} className="ps-history-item-card">
                                <div className="ps-file-row">
                                  <div className="dt-row-info">
                                    <span className="dt-row-label">{item.title}</span>
                                    <code className="dt-row-mono">{item.filePath}</code>
                                  </div>
                                  <span className={`ps-badge is-${badge.tone}`}>{badge.label}</span>
                                </div>
                                {item.error && (
                                  <div className="ps-card-meta" style={{ color: 'var(--dt-err)' }}>
                                    {item.error}
                                  </div>
                                )}
                                {item.conflictDiff && (
                                  <div className="ps-inline-feedback is-warning">
                                    <AlertTriangle size={13} />
                                    <span>{item.conflictDiff}</span>
                                  </div>
                                )}
                                {item.backupExpiresAt && (
                                  <div className="ps-card-meta">
                                    独立备份有效期至：{new Date(item.backupExpiresAt * 1000).toLocaleDateString()}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Footer Note + Backup Retention Panel */}
      <section className="dt-group">
        <button
          type="button"
          className="ps-collapse-bar"
          aria-expanded={backupPanelOpen}
          onClick={() => setBackupPanelOpen((v) => !v)}
        >
          <span className="ps-card-head-left">
            {backupPanelOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <HardDrive size={14} />
            <span className="ps-card-title">备份与保留期限</span>
          </span>
          <span className="ps-card-meta">恢复只改变本机配置。历史发送内容无法撤回。</span>
        </button>

        {backupPanelOpen && (
          <div className="ps-overview-detail">
            <div className="ps-card-head">
              <div className="ps-muted-text">
                {backupSummary
                  ? `当前共有 ${backupSummary.backupCount} 份受控备份（占用 ${formatBytes(backupSummary.totalBytes)}），保留期限 ${backupSummary.retentionDays} 天，已过期 ${backupSummary.expiredCount} 份。`
                  : '暂无备份统计。'}
              </div>
              <div className="ps-btn-row">
                <button
                  type="button"
                  className="dt-btn"
                  disabled={!backendConnected || isBusy || !backupSummary || backupSummary.expiredCount === 0}
                  onClick={() => onCleanupBackups(true)}
                >
                  <Trash2 size={12} />
                  <span>清理过期备份</span>
                </button>
              </div>
            </div>
            <div className="ps-card-meta">
              操作摘要与原配置备份分开保存。备份到期或被清理后，对应的恢复按钮将自动撤下，避免误导恢复。
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
