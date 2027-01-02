import { subscribeTauriEvent } from '../../utils/tauriEventListener';
import { useCallback, useEffect, useRef } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import { type Page } from '../../types/navigation';
import { useGlobalModal } from '../../hooks/useGlobalModal';
import type { UpdateCheckSource } from '../../types/updater';
import {
  dispatchExternalProviderImportEvent,
  normalizeExternalProviderImportPayload,
  type ExternalProviderImportPayload,
} from '../../utils/externalProviderImport';
import { EXTERNAL_IMPORT_DEDUPE_WINDOW_MS, buildExternalImportDedupeKey, isVersionLowerThan } from './pageRouting';

// 桌面事件和启动时暂存的链接必须共用一份去重记录。
export function useExternalImport(setPage: (page: Page) => void) {
  const { t } = useTranslation();
  const { showModal } = useGlobalModal();
  const externalImportHandledAtRef = useRef<Map<string, number>>(new Map());
  const ensureExternalImportVersionCompatible = useCallback(
    async (payload: ExternalProviderImportPayload): Promise<boolean> => {
      const requiredVersion = payload.minAppVersion?.trim().replace(/^v/i, '');
      if (!requiredVersion) return true;

      let currentVersion = '';
      try {
        currentVersion = await getVersion();
      } catch (error) {
        console.warn('[ExternalImport][App] 读取当前应用版本失败，已终止外部导入', error);
      }

      if (currentVersion && !isVersionLowerThan(currentVersion, requiredVersion)) {
        return true;
      }

      showModal({
        title: t('common.shared.externalImport.versionUnsupportedTitle', '应用版本过低'),
        description: t(
          'common.shared.externalImport.versionUnsupportedDesc',
          '暂不支持此方式，请下载最新版。',
        ),
        width: 'sm',
        actions: [
          {
            id: 'check-update',
            label: t('common.shared.externalImport.checkUpdate', '检查更新'),
            variant: 'primary',
            onClick: () => {
              window.dispatchEvent(
                new CustomEvent('update-check-requested', {
                  detail: { source: 'manual' satisfies UpdateCheckSource },
                }),
              );
            },
          },
          {
            id: 'close',
            label: t('common.close', '关闭'),
            variant: 'secondary',
          },
        ],
      });
      console.warn('[ExternalImport][App] 当前版本不支持外部导入方式，已终止导入', {
        currentVersion: currentVersion || null,
        providerId: payload.providerId,
      });
      return false;
    },
    [showModal, t],
  );

  const handleExternalProviderImportRawPayload = useCallback(async (rawPayload: unknown) => {
    const normalized = normalizeExternalProviderImportPayload(rawPayload);
    if (!normalized) {
      console.warn('[ExternalImport][App] payload 归一化失败，已忽略');
      return;
    }
    if (!(await ensureExternalImportVersionCompatible(normalized))) {
      return;
    }
    const now = Date.now();
    for (const [key, handledAt] of externalImportHandledAtRef.current) {
      if (now - handledAt > EXTERNAL_IMPORT_DEDUPE_WINDOW_MS) {
        externalImportHandledAtRef.current.delete(key);
      }
    }
    const dedupeKey = buildExternalImportDedupeKey(normalized);
    if (externalImportHandledAtRef.current.has(dedupeKey)) {
      console.info('[ExternalImport][App] 重复外部导入 payload 已忽略');
      return;
    }
    const handled = externalImportHandledAtRef.current;
    handled.set(dedupeKey, now);
    // The key contains import contents. Expire it even if no later link arrives.
    window.setTimeout(() => {
      if (handled.get(dedupeKey) === now) handled.delete(dedupeKey);
    }, EXTERNAL_IMPORT_DEDUPE_WINDOW_MS);
    console.info('[ExternalImport][App] payload 归一化成功:', {
      providerId: normalized.providerId,
      page: normalized.page,
      autoImport: normalized.autoImport,
      hasImportUrl: Boolean(normalized.importUrl),
    });
    setPage(normalized.page);
    window.setTimeout(() => {
      console.info('[ExternalImport][App] 分发前端外部导入事件');
      dispatchExternalProviderImportEvent(normalized);
    }, 0);
  }, [ensureExternalImportVersionCompatible, setPage]);
  useEffect(() => {
    return subscribeTauriEvent('external:provider-import', (event) => {
      console.info('[ExternalImport][App] 收到 Tauri 事件 external:provider-import');
      void handleExternalProviderImportRawPayload(event.payload);
    });
  }, [handleExternalProviderImportRawPayload]);

  useEffect(() => {
    let canceled = false;
    void invoke<unknown>('external_import_take_pending')
      .then((payload) => {
        if (canceled) return;
        if (!payload) {
          console.info('[ExternalImport][App] 启动时无待处理导入 payload');
          return;
        }
        console.info('[ExternalImport][App] 启动时读取到待处理导入 payload');
        void handleExternalProviderImportRawPayload(payload);
      })
      .catch((error) => {
        console.warn('[ExternalImport] 读取待处理导入请求失败:', error);
      });
    return () => {
      canceled = true;
    };
  }, [handleExternalProviderImportRawPayload]);
}
