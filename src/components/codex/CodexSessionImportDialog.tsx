import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight, RefreshCw, Upload, X } from 'lucide-react';
import { ModalErrorMessage, useModalErrorState } from '../ModalErrorMessage';
import { SingleSelectDropdown, type SingleSelectOption } from '../SingleSelectDropdown';
import { useDialogControls } from '../../hooks/useDialogControls';
import { displayError } from '../../utils/displayError';
import { validateSessionImportPaths } from '../../services/codexInstanceService';
import type { CodexSessionImportPreviewItem } from '../../types/codex';
import type { InstanceProfile } from '../../types/instance';
import type { useSessionImportPreview } from './useSessionImportPreview';
import { formatBytes } from './sessionDisplay';

type Props = {
  state: NonNullable<ReturnType<typeof useSessionImportPreview>['dialog']>;
  orderedInstances: InstanceProfile[];
  onClose: () => void;
  onTarget: (target: string) => void;
  onImport: (file: string, target: string, ids: string[], mappings: Record<string, string>) => void;
};

export function CodexSessionImportDialog({ state, orderedInstances, onClose, onTarget, onImport }: Props) {
  const { t } = useTranslation();
  const { preview: importPreview, loading: loadingImportPreview, target: importTargetInstanceId } = state;
  const [importCwdMappings, setImportCwdMappings] = useState<Record<string, string>>({});
  const [selectedImportIds, setSelectedImportIds] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);
  const {
    message: importModalError,
    scrollKey: importModalErrorScrollKey,
    set: setImportModalError,
  } = useModalErrorState();
  const [importPathErrors, setImportPathErrors] = useState<Record<string, string>>({});
  const importPathInputs = useRef<Record<string, HTMLInputElement | null>>({});
  useEffect(() => {
    const source = Object.keys(importPathErrors)[0];
    if (!source) return;
    const input = importPathInputs.current[source];
    const mappings = input?.closest('details');
    if (mappings) mappings.open = true;
    input?.scrollIntoView({ block: 'center' });
    input?.focus();
  }, [importPathErrors]);
  const selectedImportIdSet = useMemo(() => new Set(selectedImportIds), [selectedImportIds]);
  const importTargetOptions = useMemo<SingleSelectOption[]>(
    () =>
      orderedInstances.map((instance) => ({
        value: instance.id,
        label: instance.isDefault
          ? t('instances.defaultName', '默认实例')
          : instance.name || t('instances.defaultName', '默认实例'),
      })),
    [orderedInstances, t],
  );
  const importReadyItems = useMemo(
    () => importPreview?.items.filter((item) => item.status === 'ready') ?? [],
    [importPreview],
  );
  const importSourceCwds = useMemo(
    () =>
      Array.from(
        new Set(
          importReadyItems
            .map((item) => item.cwd.trim())
            .filter((cwd) => cwd.length > 0),
        ),
      ).sort((left, right) => left.localeCompare(right)),
    [importReadyItems],
  );

  const allImportReadySelected = importReadyItems.length > 0
    && importReadyItems.every((item) => selectedImportIdSet.has(item.sessionId));

  useEffect(() => {
    // 只默认选中当前目标中可导入的会话，重复项和冲突项始终排除。
    setSelectedImportIds(importReadyItems.map((item) => item.sessionId));
  }, [importReadyItems]);

  const handleCloseImportModal = () => {
    if (!importing) onClose();
  };
  const importDialog = useDialogControls(true, handleCloseImportModal, !importing);

  const handleChangeImportTarget = (target: string) => {
    if (!target || importing) return;
    setImportPathErrors({});
    setImportModalError(null);
    setSelectedImportIds([]);
    onTarget(target);
  };

  const toggleImportSession = (item: CodexSessionImportPreviewItem) => {
    if (item.status !== 'ready') return;
    setSelectedImportIds((prev) =>
      prev.includes(item.sessionId)
        ? prev.filter((id) => id !== item.sessionId)
        : [...prev, item.sessionId],
    );
  };

  const toggleAllImportReady = () => {
    if (importReadyItems.length === 0) return;
    setSelectedImportIds((prev) => {
      const next = new Set(prev);
      if (importReadyItems.every((item) => next.has(item.sessionId))) {
        importReadyItems.forEach((item) => next.delete(item.sessionId));
      } else {
        importReadyItems.forEach((item) => next.add(item.sessionId));
      }
      return Array.from(next);
    });
  };

  const handleImportSelectedSessions = async () => {
    if (!importPreview) {
      setImportModalError(t('codex.sessionManager.importModal.noPackage', '请先选择会话包'));
      return;
    }
    if (!importTargetInstanceId) {
      setImportModalError(t('codex.sessionManager.targetModal.pickTarget', '请选择目标实例'));
      return;
    }
    if (selectedImportIds.length === 0) {
      setImportModalError(t('codex.sessionManager.importModal.pickOne', '请至少选择一条可导入会话'));
      return;
    }

    setImporting(true);
    setImportModalError(null);
    setImportPathErrors({});
    const selectedSources = new Set(importReadyItems
      .filter((item) => selectedImportIds.includes(item.sessionId)).map((item) => item.cwd.trim()));
    const cwdMappings = Object.fromEntries(Object.entries(importCwdMappings)
      .map(([source, target]) => [source.trim(), target.trim()] as const)
      .filter(([source, target]) => selectedSources.has(source) && target.length > 0 && source !== target));
    try {
      if (Object.keys(cwdMappings).length > 0) {
        const errors = await validateSessionImportPaths(cwdMappings);
        if (Object.keys(errors).length > 0) {
          setImportPathErrors(errors);
          setImporting(false);
          return;
        }
      }
    } catch (error) {
      setImportModalError(displayError(error));
      setImporting(false);
      return;
    }
    onImport(importPreview.importFilePath, importTargetInstanceId, selectedImportIds, cwdMappings);
  };

  const getImportStatusLabel = (item: CodexSessionImportPreviewItem): string => {
    if (item.status === 'ready') {
      return t('codex.sessionManager.importModal.statusReady', '可导入');
    }
    if (item.status === 'duplicate') {
      return t('codex.sessionManager.importModal.statusDuplicate', '已存在');
    }
    if (item.status === 'conflict') {
      return t('codex.sessionManager.importModal.statusConflict', '冲突');
    }
    return t('codex.sessionManager.importModal.statusInvalid', '无效');
  };

  return (
    <div className="modal-overlay">
      <div {...importDialog} aria-labelledby="codex-session-import-title" className="modal codex-session-import-modal" onClick={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <h2 id="codex-session-import-title">{t('codex.sessionManager.importModal.title', '导入会话')}</h2>
          <button
            className="modal-close"
            type="button"
            onClick={handleCloseImportModal}
            disabled={importing}
            aria-label={t('common.close', '关闭')}
          >
            <X size={18} />
          </button>
        </div>
        <div className="modal-body">
          <ModalErrorMessage message={importModalError ?? state.error} scrollKey={importModalErrorScrollKey} />
          <p className="codex-session-import-modal__hint">
            {t(
              'codex.sessionManager.importModal.hint',
              '会话包只导入 rollout 文件和 session_index 条目，不包含账号、Token、API Key 或应用配置；目标实例已有同 ID 会话时会跳过。',
            )}
          </p>
          <label className="codex-session-target-modal__field">
            <span>{t('codex.sessionManager.targetModal.targetInstance', '目标实例')}</span>
            <SingleSelectDropdown
              className="codex-session-target-modal__select"
              value={importTargetInstanceId}
              options={importTargetOptions}
              onChange={(value) => void handleChangeImportTarget(value)}
              disabled={importing || loadingImportPreview}
              ariaLabel={t('codex.sessionManager.targetModal.targetInstance', '目标实例')}
              menuMaxHeight={240}
            />
          </label>
          {importPreview ? (
            <div className="codex-session-import-modal__summary">
              <span>
                {t('codex.sessionManager.importModal.totalCount', {
                  defaultValue: '会话包 {{count}} 条',
                  count: importPreview.totalSessionCount,
                })}
              </span>
              <span>
                {t('codex.sessionManager.importModal.readyCount', {
                  defaultValue: '可导入 {{count}} 条',
                  count: importPreview.importableSessionCount,
                })}
              </span>
              <button
                className="btn btn-secondary codex-session-import-modal__select-all"
                type="button"
                onClick={toggleAllImportReady}
                disabled={importing || loadingImportPreview || importReadyItems.length === 0}
              >
                {allImportReadySelected
                  ? t('codex.sessionManager.actions.clearSelectedSessions', '取消全选')
                  : t('codex.sessionManager.importModal.selectReady', '选择可导入')}
              </button>
            </div>
          ) : null}
          {!loadingImportPreview && importSourceCwds.length > 0 ? (
            <details className="codex-session-import-mappings">
              <summary>
                <ChevronRight size={15} aria-hidden="true" />
                <strong>{t('codex.sessionManager.importModal.cwdMappingTitle')}</strong>
                <span>{importSourceCwds.length}</span>
              </summary>
              <div className="codex-session-import-mappings__intro">
                <p>
                  {t(
                    'codex.sessionManager.importModal.cwdMappingHint',
                    '将源工作目录映射到此电脑上已添加到 Codex 的项目路径；留空则保留源路径。',
                  )}
                </p>
              </div>
              <div className="codex-session-import-mappings__list">
                {importSourceCwds.map((sourceCwd) => (
                  <label className="codex-session-import-mappings__row" key={sourceCwd}>
                    <code className="codex-session-import-mappings__source" title={sourceCwd}>
                      {sourceCwd}
                    </code>
                    <input
                      className="codex-session-import-mappings__target"
                      ref={(input) => { importPathInputs.current[sourceCwd.trim()] = input; }}
                      aria-invalid={Boolean(importPathErrors[sourceCwd.trim()])}
                      type="text"
                      value={importCwdMappings[sourceCwd] ?? ''}
                      placeholder={t(
                        'codex.sessionManager.importModal.cwdTargetPlaceholder',
                        '输入此电脑上的项目绝对路径',
                      )}
                      aria-label={`${t('codex.sessionManager.importModal.cwdMappingTitle', '项目路径映射')}: ${sourceCwd}`}
                      disabled={importing}
                      onChange={(event) => {
                        setImportPathErrors({});
                        setImportModalError(null);
                        setImportCwdMappings((previous) => ({
                          ...previous,
                          [sourceCwd]: event.target.value,
                        }));
                      }}
                    />
                    {importPathErrors[sourceCwd.trim()] ? (
                      <span className="codex-session-import-mappings__error" role="alert">
                        {t(`codex.sessionManager.importModal.${importPathErrors[sourceCwd.trim()]}`)}
                      </span>
                    ) : null}
                  </label>
                ))}
              </div>
            </details>
          ) : null}
          {loadingImportPreview ? (
            <div className="codex-session-restore-modal__empty">
              <RefreshCw size={28} className="icon-spin empty-icon" />
              <h3>{t('codex.sessionManager.importModal.previewing', '正在预览会话包...')}</h3>
            </div>
          ) : null}
          {!loadingImportPreview && importPreview ? (
            <div className="codex-session-import-list">
              {importPreview.items.map((item) => (
                <label
                  className={`codex-session-import-row is-${item.status}`}
                  key={item.sessionId}
                >
                  <div className="codex-session-import-row__left">
                    <input
                      className="codex-session-row__checkbox"
                      type="checkbox"
                      checked={selectedImportIdSet.has(item.sessionId)}
                      disabled={item.status !== 'ready' || importing}
                      onChange={() => toggleImportSession(item)}
                    />
                    <div className="codex-session-import-row__content">
                      <span className="codex-session-import-row__title" title={item.title}>
                        {item.title || t('codex.sessionManager.untitled', '未命名会话')}
                      </span>
                      <span className="codex-session-import-row__meta" title={item.cwd}>
                        {item.cwd}
                      </span>
                      {item.existingInstanceNames.length > 0 ? (
                        <span className="codex-session-import-row__meta">
                          {t('codex.sessionManager.importModal.existsIn', {
                            defaultValue: '已存在于：{{names}}',
                            names: item.existingInstanceNames.join(' / '),
                          })}
                        </span>
                      ) : null}
                      {item.reason ? (
                        <span className="codex-session-import-row__reason">{item.reason}</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="codex-session-import-row__right">
                    <span className={`codex-session-import-row__status is-${item.status}`}>
                      {getImportStatusLabel(item)}
                    </span>
                    <span className="codex-session-import-row__size">{formatBytes(item.sizeBytes)}</span>
                  </div>
                </label>
              ))}
            </div>
          ) : null}
        </div>
        <div className="modal-footer">
          <button
            className="btn btn-secondary"
            type="button"
            onClick={handleCloseImportModal}
            disabled={importing}
          >
            {t('common.cancel', '取消')}
          </button>
          <button
            className="btn btn-primary"
            type="button"
            onClick={() => void handleImportSelectedSessions()}
            disabled={importing || loadingImportPreview || selectedImportIds.length === 0}
          >
            <Upload size={14} className={importing ? 'icon-spin' : undefined} />
            {t('codex.sessionManager.importModal.confirm', '导入选中会话')} ({selectedImportIds.length})
          </button>
        </div>
      </div>
    </div>
  );
}
