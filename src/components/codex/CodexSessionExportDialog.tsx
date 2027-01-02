import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { save as saveFileDialog } from '@tauri-apps/plugin-dialog';
import { Check, Download, Folder, FolderOpen, RefreshCw, RotateCcw, Search, Trash2, X } from 'lucide-react';
import { ModalErrorMessage, useModalErrorState } from '../ModalErrorMessage';
import { SingleSelectDropdown } from '../SingleSelectDropdown';
import { useDialogControls } from '../../hooks/useDialogControls';
import type { CodexSessionExportPreview, CodexSessionExportPreviewItem } from '../../types/codex';
import { displayError } from '../../utils/displayError';
import { formatBytes, formatRelativeTime } from './sessionDisplay';
import { useSessionExportSelection, type ExportSelectionFilter } from './useSessionExportSelection';

function buildDefaultSessionExportName(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  const timestamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '-',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('');
  return `codex-sessions-${timestamp}.zip`;
}

type Props = {
  preview: CodexSessionExportPreview | null;
  loading: boolean;
  previewError: string | null;
  exporting: boolean;
  isZh: boolean;
  onClose: () => void;
  onConfirm: (sessionIds: string[], path: string) => Promise<void>;
};

// 选择、筛选和文件位置只属于当前弹窗。确认后只向传输任务提交当时的 ID 快照。
export function CodexSessionExportDialog({
  preview: exportPreview, loading: loadingExportPreview, previewError, exporting, isZh,
  onClose: handleCloseExportModal, onConfirm,
}: Props) {
  const { t } = useTranslation();
  const {
    removedExportIds, selectedExportIdSet, exportableSessionIds,
    exportSourceOptions, exportSelectionFilterOptions, exportAvailableItems, exportFilteredItems,
    exportAvailableSizeBytes, exportSelectedSizeBytes, exportSourceFilter, exportSelectionFilter,
    setExportSourceFilter, setExportSelectionFilter, selectPreview,
    addExportSelection, removeExportSelection, removeExportItems, toggleExportSession,
    keepFilteredExportItems, removeUncheckedExportItems, restoreRemovedExportItems,
  } = useSessionExportSelection(exportPreview);
  const [exportPath, setExportPath] = useState('');

  const {
    message: exportModalError,
    scrollKey: exportModalErrorScrollKey,
    set: setExportModalError,
  } = useModalErrorState();
  const exportDialog = useDialogControls(true, handleCloseExportModal, !exporting);
  useEffect(() => {
    if (exportPreview) selectPreview(exportPreview);
  }, [exportPreview, selectPreview]);

  const handleChooseExportPath = async () => {
    setExportModalError(null);
    try {
      const selected = await saveFileDialog({
        defaultPath: buildDefaultSessionExportName(),
        filters: [{ name: 'ZIP', extensions: ['zip'] }],
      });
      if (selected) setExportPath(selected);
    } catch (error) {
      setExportModalError(displayError(error));
    }
  };

  const handleConfirmExportSessions = async () => {
    if (!exportPreview) {
      setExportModalError(t('codex.sessionManager.exportModal.noPreview', '请先完成导出预览'));
      return;
    }
    if (exportableSessionIds.length === 0) {
      setExportModalError(t('codex.sessionManager.exportModal.noExportable', '没有可导出的会话'));
      return;
    }
    if (!exportPath) {
      setExportModalError(t('codex.sessionManager.exportModal.pickPath', '请选择导出位置'));
      return;
    }

    await onConfirm([...exportableSessionIds], exportPath);
  };

  return (
    <div className="modal-overlay">
      <div {...exportDialog} aria-labelledby="codex-session-export-title" className="modal codex-session-export-modal" onClick={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <h2 id="codex-session-export-title">{t('codex.sessionManager.exportModal.title', '导出会话')}</h2>
          <button
            className="modal-close"
            type="button"
            onClick={handleCloseExportModal}
            disabled={exporting}
            aria-label={t('common.close', '关闭')}
          >
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">
          <ModalErrorMessage message={previewError ?? exportModalError} scrollKey={exportModalErrorScrollKey} />
          <p className="codex-session-export-modal__hint">
            {t(
              'codex.sessionManager.exportModal.hint',
              '导出前可先确认会话列表、来源实例和文件大小；会话包只包含 rollout 文件和 session_index 条目，不包含账号、Token、API Key 或应用配置。',
            )}
          </p>
          {loadingExportPreview ? (
            <div className="codex-session-restore-modal__empty">
              <RefreshCw size={28} className="icon-spin empty-icon" />
              <h3>{t('codex.sessionManager.exportModal.previewing', '正在预览会话...')}</h3>
            </div>
          ) : null}
          {!loadingExportPreview && exportPreview ? (
            <>
              <div className="codex-session-export-modal__summary">
                <span>
                  {t('codex.sessionManager.exportModal.selectedExportCount', {
                    defaultValue: '已选 {{selected}} / 可导出 {{total}}',
                    selected: exportableSessionIds.length,
                    total: exportAvailableItems.length,
                  })}
                </span>
                <span>
                  {t('codex.sessionManager.exportModal.selectedSize', {
                    defaultValue: '已选大小 {{selected}} / 总计 {{total}}',
                    selected: formatBytes(exportSelectedSizeBytes),
                    total: formatBytes(exportAvailableSizeBytes),
                  })}
                </span>
                <span>
                  {t('codex.sessionManager.exportModal.missingCount', {
                    defaultValue: '缺失 {{count}} 条',
                    count: exportPreview.missingSessionCount,
                  })}
                </span>
              </div>
              {removedExportIds.length > 0 ? (
                <div className="codex-session-export-modal__notice is-neutral">
                  <span>
                    {t('codex.sessionManager.exportModal.removedNotice', {
                      defaultValue: '已从本次导出列表移出 {{count}} 条',
                      count: removedExportIds.length,
                    })}
                  </span>
                  <button
                    className="btn btn-secondary codex-session-export-modal__notice-action"
                    type="button"
                    onClick={restoreRemovedExportItems}
                    disabled={exporting}
                  >
                    <RotateCcw size={13} />
                    {t('codex.sessionManager.exportModal.restoreRemoved', '恢复列表')}
                  </button>
                </div>
              ) : null}
              <div className="codex-session-export-modal__path">
                <div className="codex-session-export-modal__path-copy">
                  <strong>{t('codex.sessionManager.exportModal.exportPath', '导出位置')}</strong>
                  <span title={exportPath}>
                    {exportPath || t('codex.sessionManager.exportModal.pathUnset', '尚未选择导出位置')}
                  </span>
                </div>
                <button
                  className="btn btn-secondary"
                  type="button"
                  onClick={() => void handleChooseExportPath()}
                  disabled={exporting}
                >
                  <FolderOpen size={14} />
                  {t('codex.sessionManager.exportModal.choosePath', '选择位置')}
                </button>
              </div>
              {exportPreview.missingSessionCount > 0 ? (
                <div className="codex-session-export-modal__notice">
                  {t('codex.sessionManager.exportModal.missingNotice', {
                    defaultValue: '{{count}} 条会话已不在当前实例集合中，导出时会跳过。',
                    count: exportPreview.missingSessionCount,
                  })}
                </div>
              ) : null}
              {exportPreview.unavailable?.map((item) => (
                <div key={item.sessionId} className="codex-session-export-modal__notice">
                  <strong>{item.title}</strong>
                  <div>{item.reason}</div>
                </div>
              ))}
              {exportAvailableItems.length > 0 ? (
                <>
                  <div className="codex-session-export-filter">
                    <label className="codex-session-export-filter__field">
                      <span>{t('codex.sessionManager.exportModal.sourceLabel', '来源')}</span>
                      <SingleSelectDropdown
                        className="codex-session-export-filter__select"
                        value={exportSourceFilter}
                        options={exportSourceOptions}
                        onChange={setExportSourceFilter}
                        disabled={exporting}
                        ariaLabel={t('codex.sessionManager.exportModal.sourceLabel', '来源')}
                        menuMaxHeight={240}
                      />
                    </label>
                    <label className="codex-session-export-filter__field">
                      <span>{t('codex.sessionManager.exportModal.selectionLabel', '选择')}</span>
                      <SingleSelectDropdown
                        className="codex-session-export-filter__select"
                        value={exportSelectionFilter}
                        options={exportSelectionFilterOptions}
                        onChange={(value) => setExportSelectionFilter(value as ExportSelectionFilter)}
                        disabled={exporting}
                        ariaLabel={t('codex.sessionManager.exportModal.selectionLabel', '选择')}
                        menuMaxHeight={220}
                      />
                    </label>
                  </div>
                  <div className="codex-session-export-actions">
                    <span>
                      {t('codex.sessionManager.exportModal.visibleCount', {
                        defaultValue: '当前显示 {{visible}} / {{total}}',
                        visible: exportFilteredItems.length,
                        total: exportAvailableItems.length,
                      })}
                    </span>
                    <button
                      className="btn btn-secondary"
                      type="button"
                      onClick={() => addExportSelection(exportFilteredItems)}
                      disabled={exporting || exportFilteredItems.length === 0}
                    >
                      <Check size={13} />
                      {t('codex.sessionManager.exportModal.selectVisible', '选中筛选')}
                    </button>
                    <button
                      className="btn btn-secondary"
                      type="button"
                      onClick={() => removeExportSelection(exportFilteredItems)}
                      disabled={exporting || exportFilteredItems.length === 0}
                    >
                      <X size={13} />
                      {t('codex.sessionManager.exportModal.clearVisible', '取消筛选')}
                    </button>
                    <button
                      className="btn btn-secondary"
                      type="button"
                      onClick={keepFilteredExportItems}
                      disabled={exporting || exportFilteredItems.length === 0}
                    >
                      {t('codex.sessionManager.exportModal.keepVisibleOnly', '仅保留筛选')}
                    </button>
                    <button
                      className="btn btn-secondary"
                      type="button"
                      onClick={() => removeExportItems(exportFilteredItems)}
                      disabled={exporting || exportFilteredItems.length === 0}
                    >
                      <Trash2 size={13} />
                      {t('codex.sessionManager.exportModal.removeVisible', '移出筛选')}
                    </button>
                    <button
                      className="btn btn-secondary"
                      type="button"
                      onClick={removeUncheckedExportItems}
                      disabled={exporting || exportAvailableItems.length === exportableSessionIds.length}
                    >
                      {t('codex.sessionManager.exportModal.removeUnchecked', '移出未选')}
                    </button>
                  </div>
                  {exportFilteredItems.length > 0 ? (
                    <div className="codex-session-export-list">
                      {exportFilteredItems.map((item: CodexSessionExportPreviewItem) => {
                        const selected = selectedExportIdSet.has(item.sessionId);
                        return (
                          <div
                            className={`codex-session-export-row${selected ? ' is-selected' : ''}`}
                            key={item.sessionId}
                          >
                            <label className="codex-session-export-row__check">
                              <input
                                className="codex-session-row__checkbox"
                                type="checkbox"
                                checked={selected}
                                disabled={exporting}
                                onChange={() => toggleExportSession(item.sessionId)}
                              />
                              <span className="sr-only">
                                {t('codex.sessionManager.exportModal.selectItem', '选择导出会话')}
                              </span>
                            </label>
                            <div className="codex-session-export-row__content">
                              <span className="codex-session-export-row__title" title={item.title}>
                                {item.title || t('codex.sessionManager.untitled', '未命名会话')}
                              </span>
                              <span className="codex-session-export-row__meta" title={item.cwd}>
                                {item.cwd}
                              </span>
                              <span className="codex-session-export-row__meta" title={item.sourceInstanceName}>
                                {t('codex.sessionManager.exportModal.sourceInstance', {
                                  defaultValue: '来源：{{name}}',
                                  name: item.sourceInstanceName,
                                })}
                              </span>
                            </div>
                            <div className="codex-session-export-row__right">
                              <span className="codex-session-import-row__size">{formatBytes(item.sizeBytes)}</span>
                              <span className="codex-session-row__time">
                                {formatRelativeTime(item.updatedAt, isZh)}
                              </span>
                              <button
                                className="btn btn-secondary codex-session-export-row__remove"
                                type="button"
                                onClick={() => removeExportItems([item])}
                                disabled={exporting}
                              >
                                <Trash2 size={13} />
                                {t('codex.sessionManager.exportModal.removeItem', '移出')}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="codex-session-restore-modal__empty">
                      <Search size={32} className="empty-icon" />
                      <h3>{t('codex.sessionManager.exportModal.emptyFilteredTitle', '当前筛选无会话')}</h3>
                      <p>{t('codex.sessionManager.exportModal.emptyFilteredDesc', '调整搜索、来源或选择状态后再试。')}</p>
                    </div>
                  )}
                </>
              ) : (
                <div className="codex-session-restore-modal__empty">
                  <Folder size={32} className="empty-icon" />
                  <h3>{t('codex.sessionManager.exportModal.emptyTitle', '没有可导出的会话')}</h3>
                </div>
              )}
            </>
          ) : null}
        </div>
        <div className="modal-footer">
          <button
            className="btn btn-secondary"
            type="button"
            onClick={handleCloseExportModal}
            disabled={exporting}
          >
            {t('common.cancel', '取消')}
          </button>
          <button
            className="btn btn-primary"
            type="button"
            onClick={() => void handleConfirmExportSessions()}
            disabled={loadingExportPreview || exporting || !exportPath || exportableSessionIds.length === 0}
          >
            <Download size={14} className={exporting ? 'icon-spin' : undefined} />
            {t('codex.sessionManager.exportModal.confirm', '确认导出')} ({exportableSessionIds.length})
          </button>
        </div>
      </div>
    </div>
  );
}
