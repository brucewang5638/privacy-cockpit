import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Zap } from 'lucide-react';
import { confirm as confirmDialog } from '@tauri-apps/plugin-dialog';
import * as codexService from '../../services/codexService';
import type { CodexExperimentalModelDefinition, CodexQuickConfig } from '../../types/codex';
import { getCodexExperimentalModelErrorMessage } from '../../utils/codexExperimentalModel';
import { CodexExperimentalModelEditor } from './CodexExperimentalModelEditor';

// 设置面板挂载时才读取模型目录，维护配置后由宿主重新挂载。
export function CodexModelCatalogSettings() {
  const { t } = useTranslation();
  const [codexModelManagementConfig, setCodexModelManagementConfig] =
    useState<CodexQuickConfig | null>(null);
  const [codexModelManagementLoading, setCodexModelManagementLoading] = useState(false);
  const [codexModelManagementSaving, setCodexModelManagementSaving] = useState(false);
  const [codexModelManagementError, setCodexModelManagementError] = useState<string | null>(null);
  const [codexModelManagementNotice, setCodexModelManagementNotice] = useState<string | null>(null);
  const [codexModelManagementModels, setCodexModelManagementModels] = useState<
    CodexExperimentalModelDefinition[]
  >([]);
  const [codexModelManagementDefaultModelId, setCodexModelManagementDefaultModelId] =
    useState<string | null>(null);
  const [codexModelManagementModelsError, setCodexModelManagementModelsError] =
    useState<string | null>(null);

  const loadCodexModelManagement = useCallback(async () => {
    setCodexModelManagementLoading(true);
    setCodexModelManagementError(null);
    setCodexModelManagementNotice(null);
    try {
      const loaded = await codexService.getCodexQuickConfig();
      setCodexModelManagementConfig(loaded);
      setCodexModelManagementModels(loaded.experimental_model_catalog_models);
      setCodexModelManagementDefaultModelId(
        loaded.experimental_model_catalog_default_model_id ?? null,
      );
      setCodexModelManagementModelsError(null);
    } catch (loadError) {
      setCodexModelManagementError(
        t('quickSettings.codex.quickConfig.loadFailed', {
          error: String(loadError),
        }),
      );
    } finally {
      setCodexModelManagementLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void loadCodexModelManagement();
  }, [loadCodexModelManagement]);

  // 仅从关闭切到开启时确认，编辑和开关共用一个保存与回读流程。
  const persist = async (enabled: boolean) => {
    if (!codexModelManagementConfig || codexModelManagementSaving) return;
    setCodexModelManagementSaving(true);
    setCodexModelManagementError(null);
    setCodexModelManagementNotice(null);
    try {
      const saved = await codexService.saveCodexModelCatalog(
        enabled,
        codexModelManagementModels,
        codexModelManagementDefaultModelId,
      );
      setCodexModelManagementConfig(saved);
      setCodexModelManagementModels(saved.experimental_model_catalog_models);
      setCodexModelManagementDefaultModelId(
        saved.experimental_model_catalog_default_model_id ?? null,
      );
      setCodexModelManagementModelsError(null);
      setCodexModelManagementNotice(t('quickSettings.codex.quickConfig.saveSuccess'));
      window.dispatchEvent(new Event('config-updated'));
    } catch (saveError) {
      setCodexModelManagementError(
        getCodexExperimentalModelErrorMessage(t, saveError) ??
          t('quickSettings.codex.quickConfig.saveFailed', {
            error: String(saveError),
          }),
      );
    } finally {
      setCodexModelManagementSaving(false);
    }
  };

  const toggleCodexModelManagement = async () => {
    if (!codexModelManagementConfig || codexModelManagementSaving) return;
    const enabled = !codexModelManagementConfig.experimental_model_catalog_enabled;
    if (enabled) {
      const confirmed = await confirmDialog(
        t('codex.modelManagement.enableConfirmDescription'),
        {
          title: t('codex.modelManagement.enableConfirmTitle'),
          okLabel: t('codex.modelManagement.enable'),
          cancelLabel: t('common.cancel'),
          kind: 'warning',
        },
      );
      if (!confirmed) return;
    }
    await persist(enabled);
  };

  const saveCodexManagedModels = async () => {
    if (!codexModelManagementConfig?.experimental_model_catalog_enabled) return;
    if (codexModelManagementModelsError) {
      setCodexModelManagementError(codexModelManagementModelsError);
      return;
    }
    await persist(true);
  };

  return (
    <div className="qs-codex-experimental-model">
      <div className="qs-row qs-row--top">
        <div className="qs-row-label">
          <Zap size={15} />
          <span>{t('codex.modelManagement.title')}</span>
        </div>
        <div className="qs-row-control">
          <button
            type="button"
            className={`btn btn-sm ${
              codexModelManagementConfig?.experimental_model_catalog_enabled
                ? 'btn-outline'
                : 'btn-primary'
            }`}
            onClick={() => void toggleCodexModelManagement()}
            disabled={
              codexModelManagementLoading ||
              codexModelManagementSaving ||
              !codexModelManagementConfig ||
              (!codexModelManagementConfig.experimental_model_catalog_enabled &&
                !codexModelManagementConfig.experimental_model_catalog_available)
            }
          >
            {codexModelManagementSaving
              ? t('common.saving')
              : codexModelManagementConfig?.experimental_model_catalog_enabled
                ? t('codex.modelManagement.disable')
                : t('codex.modelManagement.enable')}
          </button>
        </div>
      </div>
      <div className="qs-hint">
        {codexModelManagementConfig?.experimental_model_catalog_enabled
          ? t('codex.modelManagement.enabledDescription')
          : t('codex.modelManagement.disabledDescription')}
      </div>
      {!codexModelManagementConfig?.experimental_model_catalog_enabled &&
        codexModelManagementConfig?.experimental_model_catalog_unavailable_reason ===
          'catalog_conflict' && (
          <div className="qs-codex-quick-status error">
            {t('codex.experimentalModelCatalog.unavailable.catalogConflict')}
          </div>
        )}
      {codexModelManagementConfig?.experimental_model_catalog_enabled && (
        <>
          <CodexExperimentalModelEditor
            models={codexModelManagementModels}
            defaultModelId={codexModelManagementDefaultModelId}
            mode="summary"
            onChange={(models) => {
              setCodexModelManagementModels(models);
              setCodexModelManagementError(null);
              setCodexModelManagementNotice(null);
            }}
            onDefaultModelChange={(modelId) => {
              setCodexModelManagementDefaultModelId(modelId);
              setCodexModelManagementError(null);
              setCodexModelManagementNotice(null);
            }}
            onValidationChange={setCodexModelManagementModelsError}
            disabled={codexModelManagementSaving}
          />
          <div className="qs-codex-model-management-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => void saveCodexManagedModels()}
              disabled={
                codexModelManagementSaving ||
                Boolean(codexModelManagementModelsError)
              }
            >
              {codexModelManagementSaving
                ? t('common.saving')
                : t('common.save')}
            </button>
          </div>
        </>
      )}
      {codexModelManagementError && (
        <div className="qs-codex-quick-status error">
          {codexModelManagementError}
        </div>
      )}
      {codexModelManagementNotice && (
        <div className="qs-codex-quick-status success">
          {codexModelManagementNotice}
        </div>
      )}
    </div>
  );
}
