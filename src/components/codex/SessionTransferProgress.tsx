import { Eye, Minimize2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useDialogControls } from '../../hooks/useDialogControls';
import type { SessionTransferTask } from './useSessionTransfer';

function clampPercent(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

type TransferProps = {
  task: SessionTransferTask;
  onClose: () => void;
};

function useTransferPresentation(task: SessionTransferTask) {
  const { t } = useTranslation();
  const title = task.operation === 'export'
    ? t('codex.sessionManager.transferModal.exportTitle', '导出会话')
    : t('codex.sessionManager.transferModal.importTitle', '导入会话');
  return { t, title, progress: task.progress, percent: clampPercent(task.progress.percent) };
}

export function SessionTransferSummary({ task, onClose, onReopen }: TransferProps & { onReopen: () => void }) {
  const { t, title, progress, percent } = useTransferPresentation(task);

  return (
    <div className={`codex-session-transfer-task is-${task.status}`}>
      <div className="codex-session-transfer-task__copy">
        <strong>{title}</strong>
        <span>
          {task.status === 'running'
            ? t('codex.sessionManager.transferModal.runningSummary', {
                defaultValue: '正在处理 {{current}}/{{total}}',
                current: progress.current,
                total: progress.total,
              })
            : task.status === 'success'
              ? t('codex.sessionManager.transferModal.completedSummary', '任务已完成')
              : t('codex.sessionManager.transferModal.failedSummary', '任务失败')}
        </span>
        <div className="codex-session-transfer-task__progress" aria-hidden="true">
          <span style={{ width: `${percent}%` }} />
        </div>
      </div>
      <div className="codex-session-transfer-task__actions">
        <button className="btn btn-secondary" type="button" onClick={onReopen}>
          <Eye size={14} />
          {t('codex.sessionManager.transferModal.reopen', '查看进度')}
        </button>
        {task.status !== 'running' ? (
          <button className="btn btn-secondary" type="button" onClick={onClose}>
            <X size={14} />
            {t('codex.sessionManager.transferModal.clear', '清除')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function SessionTransferDialog({ task, onClose }: TransferProps) {
  const { t, title, progress, percent } = useTransferPresentation(task);
  const running = task.status === 'running';
  const dialog = useDialogControls(true, onClose, !running);

  function phaseText() {
    const { phase } = progress;
    if (task.operation === 'export') {
      if (phase === 'collect') return t('codex.sessionManager.transferModal.phase.exportCollect', '正在收集会话...');
      if (phase === 'hash') return t('codex.sessionManager.transferModal.phase.exportHash', '正在校验会话文件...');
      if (phase === 'write') return t('codex.sessionManager.transferModal.phase.exportWrite', '正在写入会话包...');
      if (phase === 'done') return t('codex.sessionManager.transferModal.phase.done', '任务已完成');
      return t('codex.sessionManager.transferModal.phase.exportPrepare', '正在准备导出...');
    }
    if (phase === 'read') return t('codex.sessionManager.transferModal.phase.importRead', '正在读取会话包...');
    if (phase === 'write') return t('codex.sessionManager.transferModal.phase.importWrite', '正在写入目标实例...');
    if (phase === 'rebuild') return t('codex.sessionManager.transferModal.phase.importRebuild', '正在刷新官方会话索引...');
    if (phase === 'done') return t('codex.sessionManager.transferModal.phase.done', '任务已完成');
    return t('codex.sessionManager.transferModal.phase.importPrepare', '正在准备导入...');
  }

  return (
    <div className="modal-overlay">
      <div
        {...dialog} aria-labelledby="codex-session-transfer-title" className={`modal codex-session-transfer-modal is-${task.status}`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <h2 id="codex-session-transfer-title">{title}</h2>
          <button
            className="modal-close"
            type="button"
            onClick={onClose}
            aria-label={
              running
                ? t('codex.sessionManager.transferModal.minimize', '最小化')
                : t('common.close', '关闭')
            }
          >
            {running ? <Minimize2 size={18} /> : <X size={18} />}
          </button>
        </div>
        <div className="modal-body">
          <div className="codex-session-transfer-progress" role="status">
            <div className="codex-session-transfer-progress__head">
              <strong>{phaseText()}</strong>
              <span>{percent}%</span>
            </div>
            <div className="codex-session-transfer-progress__bar">
              <span style={{ width: `${percent}%` }} />
            </div>
            <div className="codex-session-transfer-current">
              <span>
                {t('codex.sessionManager.transferModal.current', {
                  defaultValue: '{{current}} / {{total}}',
                  current: progress.current,
                  total: progress.total,
                })}
              </span>
              {progress.currentLabel ? <span>{progress.currentLabel}</span> : null}
            </div>
          </div>
          {task.message ? (
            <div className="codex-session-transfer-result is-success">{task.message}</div>
          ) : null}
          {task.error ? (
            <div className="codex-session-transfer-result is-error">{task.error}</div>
          ) : null}
        </div>
        <div className="modal-footer">
          {running ? (
            <button className="btn btn-secondary" type="button" onClick={onClose}>
              <Minimize2 size={14} />
              {t('codex.sessionManager.transferModal.minimize', '最小化')}
            </button>
          ) : (
            <button className="btn btn-primary" type="button" onClick={onClose}>
              <X size={14} />
              {t('common.close', '关闭')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
