import { subscribeTauriEvent } from '../../utils/tauriEventListener';
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import {
  checkVersionJump, getUpdateSettings, installLinuxUpdate, patchUpdateSettings,
  recordLastCheck, relaunchAfterUpdate, writeUpdateLog,
} from '../../services/updateService';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useTranslation } from 'react-i18next';
import { localizedVersionJump } from '../../i18n';
import type { UpdateCheckResult, UpdateInfo } from '../../components/UpdateNotification';
import type { VersionJumpInfo, UpdateCheckSource, LinuxUpdateProgressPayload, UpdateAction } from '../../types/updater';
import type { RemoteUpdatePromptMode } from '../../types/remoteConfig';
import type { Update as UpdaterUpdate } from '@tauri-apps/plugin-updater';
import { parseUpdaterReleaseNotes, resolveUpdaterDownloadUrl } from '../../utils/updaterReleaseNotes';
import { savePendingUpdateNotes } from '../../services/localUpdateNotes';
import {
  createUpdaterCanceledError,
  isRetryableUpdaterError,
  isUpdaterCanceledError,
  retryWithBackoff,
  sanitizeUpdaterErrorMessage,
  UPDATE_CHECK_RETRY_DELAYS_MS,
  UPDATE_DOWNLOAD_RETRY_DELAYS_MS,
} from '../../utils/updaterRetry';
import { UpdatePromptPolicy } from '../../utils/updatePromptPolicy';
import { createUpdaterDownloadProgress } from '../../utils/updaterDownloadProgress';
import { useUpdaterRuntime } from '../../hooks/useUpdaterRuntime';
import { canInstallUpdateInAppForRuntime, linuxUpdateProgress } from '../../utils/linuxUpdateProgress';
import {
  resolveUpdateActionAfterApplyFailure,
  resolveUpdateApplyFailureMessage,
  shouldResetPendingUpdateOnApplyFailure,
  type UpdateApplyFailureStage,
} from '../../utils/updateApplyFailureMessage';
import { isWindowsPlatform } from '../navigation/pageRouting';

const UpdateNotification = lazy(() =>
  import('../../components/UpdateNotification').then((module) => ({ default: module.UpdateNotification })),
);
const VersionJumpNotification = lazy(() =>
  import('../../components/VersionJumpNotification').then((module) => ({ default: module.VersionJumpNotification })),
);

// 自动检查和手动更新共用同一下载任务，保留取消、重试和重启恢复逻辑。
export function useAppUpdates() {
  const { t } = useTranslation();
  const isLinux = /^linux\b/i.test(navigator.platform);
  const [showUpdateNotification, setShowUpdateNotification] = useState(false);
  const [updateNotificationKey, setUpdateNotificationKey] = useState(0);
  const [versionJumpInfo, setVersionJumpInfo] = useState<VersionJumpInfo | null>(null);
  const [showVersionJumpNotification, setShowVersionJumpNotification] = useState(false);
  const [updateNotificationInfo, setUpdateNotificationInfo] = useState<UpdateInfo | null>(null);
  const [updateNotificationChecking, setUpdateNotificationChecking] = useState(false);
  const [updateRemindersEnabled, setUpdateRemindersEnabled] = useState(false);
  const [updateSkipError, setUpdateSkipError] = useState('');
  const [silentUpdateVersion, setSilentUpdateVersion] = useState<string | null>(null);
  const [updateAction, setUpdateAction] = useState<UpdateAction>({
    state: 'hidden',
    version: null,
    progress: 0,
    requiresInstall: true,
  });
  const [updateRetryStatus, setUpdateRetryStatus] = useState('');
  const [updateDownloadError, setUpdateDownloadError] = useState('');
  const [updateErrorDetails, setUpdateErrorDetails] = useState('');
  const pendingSilentUpdateRef = useRef<UpdaterUpdate | null>(null);
  const activeUpdateDownloadRef = useRef<UpdaterUpdate | null>(null);
  const updateCancelRequestedRef = useRef(false);
  const updateDownloadTaskIdRef = useRef(0);
  const updateDownloadOwnerRef = useRef<'none' | 'shared' | 'linux'>('none');
  const runSharedUpdateDownloadRef = useRef<
    ((expectedVersion: string, initialUpdate?: UpdaterUpdate) => Promise<string | undefined>) | null
  >(null);
  const updateCheckInFlightRef = useRef(false);
  const updateCheckRequestIdRef = useRef(0);
  const updatePromptPolicyRef = useRef(new UpdatePromptPolicy());
  const openUpdateNotificationDetails = useCallback((source: UpdateCheckSource = 'manual') => {
    if (source === 'manual') updatePromptPolicyRef.current.openManual();
    setUpdateSkipError('');
    setUpdateNotificationKey(Date.now());
    setShowUpdateNotification(true);
  }, []);

  const openUpdateNotification = useCallback((source: UpdateCheckSource) => {
    if (source === 'manual') {
      window.dispatchEvent(new CustomEvent('update-check-started', { detail: { source } }));
    }
    openUpdateNotificationDetails();
  }, [openUpdateNotificationDetails]);

  const closeUpdateNotification = useCallback(() => {
    updatePromptPolicyRef.current.close();
    setShowUpdateNotification(false);
    setUpdateSkipError('');
    if (updateAction.state === 'hidden') {
      setUpdateNotificationInfo(null);
      setUpdateRetryStatus('');
      setUpdateDownloadError('');
      setUpdateErrorDetails('');
    }
  }, [updateAction.state]);

  const {
    updateRuntimeInfo, updateRuntimeInfoLoaded, updateRuntimeInfoRef, loadUpdateRuntimeInfo, runUpdaterCheck,
  } = useUpdaterRuntime(writeUpdateLog);

  const openAutomaticUpdatePrompt = useCallback((
    version: string,
    mode: RemoteUpdatePromptMode,
  ) => {
    if (!updatePromptPolicyRef.current.openAutomatic(version, mode)) {
      return false;
    }
    openUpdateNotificationDetails('auto');
    writeUpdateLog('info', `远端更新策略已自动打开更新弹框: version=${version}`);
    return true;
  }, [openUpdateNotificationDetails, writeUpdateLog]);

  const applyUpdateReminderPreference = useCallback((enabled: boolean, revision?: number) => {
    const policy = updatePromptPolicyRef.current;
    if (!policy.applyPreference(enabled, revision)) return;
    setUpdateRemindersEnabled(policy.enabled);
    if (policy.shouldCloseAutomaticPrompt()) {
      policy.close();
      setShowUpdateNotification(false);
    }
  }, []);

  const prepareUpdateNotificationInfo = useCallback(async (update: UpdaterUpdate): Promise<UpdateInfo> => {
    const { releaseNotes, releaseNotesZh } = parseUpdaterReleaseNotes(update.body);
    const currentVersion = update.currentVersion || (await getVersion());
    const runtime = updateRuntimeInfoRef.current;
    const manualOnly = !canInstallUpdateInAppForRuntime(runtime, isLinux || isWindowsPlatform());
    return {
      current_version: currentVersion,
      latest_version: update.version,
      download_url: resolveUpdaterDownloadUrl(
        update.version,
        manualOnly ? undefined : update.rawJson,
        runtime?.windows_portable,
      ),
      release_notes: releaseNotes, release_notes_zh: releaseNotesZh,
    };
  }, [isLinux, updateRuntimeInfoRef]);

  const handleUpdateCheckResult = useCallback((result: UpdateCheckResult) => {
    const latestVersion = result.latestVersion;
    if (result.status === 'has_update' && latestVersion) {
      setUpdateAction((prev) => {
        if (prev.state === 'downloading' && prev.version === latestVersion) {
          return prev;
        }
        if ((prev.state === 'installing' || prev.state === 'authorizing') && prev.version === latestVersion) {
          return prev;
        }
        if (prev.state === 'ready' && prev.version === latestVersion) {
          return prev;
        }
        return {
          state: 'available',
          version: latestVersion,
          progress: 0,
          requiresInstall: true,
        };
      });
      setUpdateRetryStatus('');
    } else if (result.status === 'up_to_date') {
      setUpdateAction((prev) => {
        if (prev.state === 'ready' || prev.state === 'downloading' || prev.state === 'authorizing' || prev.state === 'installing') {
          return prev;
        }
        return {
          state: 'hidden',
          version: null,
          progress: 0,
          requiresInstall: true,
        };
      });
      setUpdateRetryStatus('');
      setUpdateDownloadError('');
      setUpdateErrorDetails('');
    }

    if (result.source === 'manual') {
      window.dispatchEvent(new CustomEvent('update-check-finished', { detail: result }));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const preferenceRevision = updatePromptPolicyRef.current.revision;
    getUpdateSettings()
      .then((settings) => {
        if (cancelled) {
          return;
        }
        applyUpdateReminderPreference(settings.remind_on_update, preferenceRevision);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [applyUpdateReminderPreference]);

  useEffect(() => {
    const handleUpdateReminderChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ enabled?: boolean }>).detail;
      if (typeof detail?.enabled === 'boolean') {
        applyUpdateReminderPreference(detail.enabled);
      }
    };
    window.addEventListener('update-reminder-changed', handleUpdateReminderChanged as EventListener);
    return () => {
      window.removeEventListener('update-reminder-changed', handleUpdateReminderChanged as EventListener);
    };
  }, [applyUpdateReminderPreference]);

  const isLinuxManagedUpdate = updateRuntimeInfo?.platform === 'linux'
    && updateRuntimeInfo.linux_managed_install_supported;
  const canInstallUpdateInApp = canInstallUpdateInAppForRuntime(updateRuntimeInfo, isLinux || isWindowsPlatform());

  const closeUpdaterHandle = useCallback(async (handle: UpdaterUpdate | null | undefined) => {
    if (!handle) {
      return;
    }
    await handle.close().catch(() => {});
  }, []);

  const runModalUpdateCheck = useCallback(async (source: UpdateCheckSource) => {
    if (
      updateDownloadOwnerRef.current === 'linux'
      || updateAction.state === 'downloading'
      || updateAction.state === 'ready'
      || updateAction.state === 'authorizing'
      || updateAction.state === 'installing'
    ) {
      openUpdateNotificationDetails(source);
      return;
    }
    const requestId = Date.now();
    updateCheckRequestIdRef.current = requestId;
    setUpdateNotificationInfo(null);
    setUpdateNotificationChecking(true);
    setUpdateRetryStatus('');
    setUpdateDownloadError('');
    setUpdateErrorDetails('');
    openUpdateNotification(source);

    try {
      const runtimeInfo = await loadUpdateRuntimeInfo();
      if (runtimeInfo?.updater_configured === false || runtimeInfo?.external_network_enabled === false) {
        if (updateCheckRequestIdRef.current !== requestId) {
          return;
        }
        const message = runtimeInfo.updater_configured === false
          ? '当前构建未配置自动更新端点'
          : '已关闭外部联网，跳过更新检查';
        writeUpdateLog('info', `交互式更新检查跳过: ${message}`);
        updatePromptPolicyRef.current.close();
        setShowUpdateNotification(false);
        setUpdateNotificationInfo(null);
        handleUpdateCheckResult({
          source,
          status: 'failed',
          error: message,
        });
        return;
      }

      const update = await retryWithBackoff(
        async () => runUpdaterCheck(runtimeInfo),
        {
          delaysMs: UPDATE_CHECK_RETRY_DELAYS_MS,
          shouldRetry: isRetryableUpdaterError,
          onRetry: ({ retryIndex, totalRetries, delayMs, error }) => {
            if (updateCheckRequestIdRef.current !== requestId) {
              return;
            }
            const compactError = sanitizeUpdaterErrorMessage(error);
            setUpdateRetryStatus(
              t('update_notification.checkRetrying', {
                attempt: retryIndex,
                total: totalRetries,
              }),
            );
            writeUpdateLog(
              'warn',
              `交互式更新检查失败，准备重试(${retryIndex}/${totalRetries})，delay=${delayMs}ms，error=${compactError}`,
            );
          },
        },
      );

      if (updateCheckRequestIdRef.current !== requestId) {
        await closeUpdaterHandle(update);
        return;
      }

      setUpdateRetryStatus('');
      if (update) {
        const info = await prepareUpdateNotificationInfo(update);
        if (updateCheckRequestIdRef.current !== requestId) {
          await closeUpdaterHandle(update);
          return;
        }
        setUpdateNotificationInfo(info);
        handleUpdateCheckResult({
          source,
          status: 'has_update',
          currentVersion: info.current_version,
          latestVersion: info.latest_version,
        });

        const settings = await getUpdateSettings().catch(() => null);
        if (updateCheckRequestIdRef.current !== requestId) {
          await closeUpdaterHandle(update);
          return;
        }
        const autoInstall = settings?.auto_install ?? true;
        const linuxManaged = runtimeInfo?.platform === 'linux' && runtimeInfo.linux_managed_install_supported;
        const inAppSupported = canInstallUpdateInAppForRuntime(runtimeInfo, isLinux || isWindowsPlatform());
        if (
          autoInstall
          && inAppSupported
          && !linuxManaged
          && updateDownloadOwnerRef.current === 'none'
          && !pendingSilentUpdateRef.current
          && runSharedUpdateDownloadRef.current
        ) {
          writeUpdateLog('info', `手动检查发现新版本，默认启动后台下载: version=${update.version}`);
          void runSharedUpdateDownloadRef.current(update.version, update).catch((err) => {
            writeUpdateLog('warn', `手动检查触发自动下载失败: error=${sanitizeUpdaterErrorMessage(err)}`);
          });
        } else {
          await closeUpdaterHandle(update);
        }
        return;
      }

      const currentVersion = await getVersion();
      if (updateCheckRequestIdRef.current !== requestId) {
        return;
      }
      updatePromptPolicyRef.current.close();
      setShowUpdateNotification(false);
      setUpdateNotificationInfo(null);
      handleUpdateCheckResult({
        source,
        status: 'up_to_date',
        currentVersion,
        latestVersion: currentVersion,
      });
    } catch (error) {
      if (updateCheckRequestIdRef.current !== requestId) {
        return;
      }
      console.error('[App] Interactive update check failed:', error);
      writeUpdateLog(
        'warn',
        `交互式更新检查失败，关闭弹窗: error=${sanitizeUpdaterErrorMessage(error)}`,
      );
      updatePromptPolicyRef.current.close();
      setShowUpdateNotification(false);
      setUpdateNotificationInfo(null);
      handleUpdateCheckResult({
        source,
        status: 'failed',
        error: String(error),
      });
    } finally {
      if (updateCheckRequestIdRef.current === requestId) {
        setUpdateNotificationChecking(false);
      }
    }
  }, [
    closeUpdaterHandle,
    handleUpdateCheckResult,
    isLinux,
    loadUpdateRuntimeInfo,
    openUpdateNotification,
    openUpdateNotificationDetails,
    prepareUpdateNotificationInfo,
    runUpdaterCheck,
    t,
    updateAction.state,
    writeUpdateLog,
  ]);

  const handleApplyPendingUpdate = useCallback(async () => {
    const targetVersion = updateAction.version || silentUpdateVersion || '';
    const shouldInstall = updateAction.state === 'ready'
      ? updateAction.requiresInstall
      : Boolean(pendingSilentUpdateRef.current);
    let failureStage: UpdateApplyFailureStage = 'install';
    try {
      writeUpdateLog(
        'info',
        `用户点击立即重启应用更新: version=${targetVersion || 'unknown'}, install_before_restart=${shouldInstall}`,
      );
      // 中转站已下线，更新前无需调用旧的停止和恢复命令。
      setUpdateRetryStatus(shouldInstall
        ? t('update_notification.installing', '正在安装更新...')
        : t('update_notification.restarting', '正在重启...'));
      setUpdateDownloadError('');
      setUpdateErrorDetails('');
      const pendingUpdate = pendingSilentUpdateRef.current;
      if (shouldInstall && pendingUpdate) {
        await pendingUpdate.install();
      }
      if (pendingUpdate) {
        await pendingUpdate.close().catch(() => {});
        pendingSilentUpdateRef.current = null;
      }
      setSilentUpdateVersion(null);
      setUpdateRetryStatus('');
      setUpdateDownloadError('');
      setUpdateErrorDetails('');
      setUpdateAction({
        state: 'ready',
        version: targetVersion || null,
        progress: 100,
        requiresInstall: false,
      });
      failureStage = 'relaunch';
      await relaunchAfterUpdate();
    } catch (error) {
      console.error('[App] Failed to apply pending update:', error);
      const compactError = sanitizeUpdaterErrorMessage(error);
      const runtimeInfo = updateRuntimeInfoRef.current ?? updateRuntimeInfo;
      const errorMessage = resolveUpdateApplyFailureMessage(
        t,
        failureStage,
        runtimeInfo?.macos_translocated === true,
      );
      // Only reset out of ready when the pending update has not been installed yet.
      const shouldResetReadyState = shouldResetPendingUpdateOnApplyFailure(
        failureStage,
        shouldInstall,
      );
      const failedPendingUpdate = shouldResetReadyState ? pendingSilentUpdateRef.current : null;
      if (shouldResetReadyState) {
        pendingSilentUpdateRef.current = null;
      }
      writeUpdateLog(
        'error',
        `用户手动应用更新失败: stage=${failureStage}, error=${compactError}`,
      );
      if (failedPendingUpdate) {
        await closeUpdaterHandle(failedPendingUpdate);
      }
      if (shouldResetReadyState) {
        setSilentUpdateVersion(null);
        setUpdateAction((prev) =>
          resolveUpdateActionAfterApplyFailure(prev, targetVersion, failureStage, shouldInstall),
        );
      }
      setUpdateRetryStatus('');
      setUpdateDownloadError(errorMessage);
      setUpdateErrorDetails(compactError);
      throw error;
    }
  }, [
    closeUpdaterHandle,
    silentUpdateVersion,
    updateAction,
    updateRuntimeInfo,
    t,
    writeUpdateLog,
  ]);

  const runLinuxManagedUpdate = useCallback(async (expectedVersion: string) => {
    if (updateDownloadOwnerRef.current !== 'none') return;
    updateDownloadOwnerRef.current = 'linux';
    setUpdateRetryStatus('');
    setUpdateDownloadError('');
    setUpdateErrorDetails('');
    setSilentUpdateVersion(null);
    setUpdateAction({
      state: 'downloading',
      version: expectedVersion,
      progress: 0,
      requiresInstall: false,
    });

    if (pendingSilentUpdateRef.current) {
      await closeUpdaterHandle(pendingSilentUpdateRef.current);
      pendingSilentUpdateRef.current = null;
    }

    writeUpdateLog('info', `Linux 托管更新开始执行: version=${expectedVersion}`);

    try {
      await installLinuxUpdate(expectedVersion);

      setUpdateAction({
        state: 'ready',
        version: expectedVersion,
        progress: 100,
        requiresInstall: false,
      });
      setUpdateRetryStatus(t('update_notification.installSuccess', '更新已安装，正在重启...'));
      setUpdateDownloadError('');
      setUpdateErrorDetails('');

      try {
        await relaunchAfterUpdate();
      } catch (error) {
        const compactError = sanitizeUpdaterErrorMessage(error);
        console.error('[App] Linux managed update installed but relaunch failed:', error);
        writeUpdateLog(
          'error',
          `Linux 托管更新安装完成但重启失败: version=${expectedVersion}, error=${compactError}`,
        );
        setUpdateRetryStatus('');
        setUpdateDownloadError(
          t('update_notification.restartRequiredAfterInstall', '更新已安装，请手动重启应用完成切换。'),
        );
        setUpdateErrorDetails(compactError);
      }
    } catch (error) {
      const cancelled = isUpdaterCanceledError(error);
      const compactError = sanitizeUpdaterErrorMessage(error);
      writeUpdateLog(cancelled ? 'info' : 'error', `Linux 托管更新未完成: version=${expectedVersion}, error=${compactError}`);
      setUpdateRetryStatus('');
      setUpdateDownloadError(
        cancelled ? t('update_notification.updateCancelled')
          : t('update_notification.installFailed', '系统安装失败，请稍后重试或手动下载安装。'),
      );
      setUpdateErrorDetails(cancelled ? '' : compactError);
      setUpdateAction((prev) => ({
        state: 'available',
        version: expectedVersion,
        progress: 0,
        requiresInstall: true,
        debPackagePath: prev.version === expectedVersion ? prev.debPackagePath : undefined,
      }));
      openUpdateNotificationDetails();
    } finally {
      updateDownloadOwnerRef.current = 'none';
    }
  }, [
    closeUpdaterHandle,
    openUpdateNotificationDetails,
    t,
    writeUpdateLog,
  ]);

  const runSharedUpdateDownload = useCallback(async (
    expectedVersion: string,
    initialUpdate?: UpdaterUpdate,
  ) => {
    if (updateDownloadOwnerRef.current !== 'none' || pendingSilentUpdateRef.current) {
      if (initialUpdate !== activeUpdateDownloadRef.current && initialUpdate !== pendingSilentUpdateRef.current) {
        await closeUpdaterHandle(initialUpdate);
      }
      writeUpdateLog('info', `复用已有更新任务，跳过重复下载: version=${expectedVersion}`);
      return;
    }
    const taskId = ++updateDownloadTaskIdRef.current;
    updateCancelRequestedRef.current = false;
    updateDownloadOwnerRef.current = 'shared';
    setUpdateRetryStatus('');
    setUpdateDownloadError('');
    setUpdateErrorDetails('');
    setUpdateAction({
      state: 'downloading',
      version: expectedVersion,
      progress: 0,
      requiresInstall: true,
    });
    writeUpdateLog('info', `统一更新任务开始下载: version=${expectedVersion}`);

    let usedAttempts = 0;
    try {
      const downloadedUpdate = await retryWithBackoff(
        async (attempt) => {
          usedAttempts = attempt;
          if (updateCancelRequestedRef.current || updateDownloadTaskIdRef.current !== taskId) {
            throw createUpdaterCanceledError();
          }

          let candidate: UpdaterUpdate | null = null;
          let acceptingProgress = true;
          try {
            candidate = attempt === 1 && initialUpdate ? initialUpdate : await runUpdaterCheck();
            if (!candidate) {
              throw new Error('No update available from updater plugin');
            }
            if (updateCancelRequestedRef.current || updateDownloadTaskIdRef.current !== taskId) {
              throw createUpdaterCanceledError();
            }
            activeUpdateDownloadRef.current = candidate;

            const candidateVersion = candidate.version;
            savePendingUpdateNotes(candidateVersion, candidate.body);
            const trackProgress = createUpdaterDownloadProgress();
            await candidate.download((event) => {
              if (!acceptingProgress || updateCancelRequestedRef.current
                || updateDownloadTaskIdRef.current !== taskId
                || activeUpdateDownloadRef.current !== candidate) {
                return;
              }
              const progress = trackProgress(event);
              setUpdateAction((prev) => {
                if (!acceptingProgress || prev.state !== 'downloading' || updateDownloadTaskIdRef.current !== taskId) {
                  return prev;
                }
                return {
                  ...prev,
                  version: candidateVersion,
                  progress,
                };
              });
            });

            if (updateCancelRequestedRef.current || updateDownloadTaskIdRef.current !== taskId) {
              throw createUpdaterCanceledError();
            }

            return candidate;
          } catch (error) {
            acceptingProgress = false;
            if (candidate) {
              await closeUpdaterHandle(candidate);
            }
            if (activeUpdateDownloadRef.current === candidate) {
              activeUpdateDownloadRef.current = null;
            }
            throw error;
          }
        },
        {
          delaysMs: UPDATE_DOWNLOAD_RETRY_DELAYS_MS,
          shouldRetry: isRetryableUpdaterError,
          onRetry: ({ retryIndex, totalRetries, delayMs, error }) => {
            if (updateCancelRequestedRef.current || updateDownloadTaskIdRef.current !== taskId) {
              throw createUpdaterCanceledError();
            }
            const compactError = sanitizeUpdaterErrorMessage(error);
            setUpdateRetryStatus(
              t('update_notification.downloadRetrying', {
                attempt: retryIndex,
                total: totalRetries,
              }),
            );
            writeUpdateLog(
              'warn',
              `统一更新下载失败，准备重试(${retryIndex}/${totalRetries})，delay=${delayMs}ms，error=${compactError}`,
            );
            setUpdateAction((prev) => {
              if (prev.state !== 'downloading' || updateDownloadTaskIdRef.current !== taskId) {
                return prev;
              }
              return {
                ...prev,
                progress: 0,
              };
            });
          },
        },
      );

      if (updateCancelRequestedRef.current || updateDownloadTaskIdRef.current !== taskId) {
        await closeUpdaterHandle(downloadedUpdate);
        return;
      }

      if (pendingSilentUpdateRef.current) {
        await closeUpdaterHandle(pendingSilentUpdateRef.current);
      }
      pendingSilentUpdateRef.current = downloadedUpdate;
      activeUpdateDownloadRef.current = null;
      setSilentUpdateVersion(downloadedUpdate.version);
      setUpdateRetryStatus('');
      setUpdateDownloadError('');
      setUpdateErrorDetails('');
      setUpdateAction({
        state: 'ready',
        version: downloadedUpdate.version,
        progress: 100,
        requiresInstall: true,
      });
      writeUpdateLog('info', `统一更新下载完成，等待重启安装: version=${downloadedUpdate.version}`);
      return downloadedUpdate.version;
    } catch (error) {
      if (isUpdaterCanceledError(error) || updateCancelRequestedRef.current || updateDownloadTaskIdRef.current !== taskId) {
        writeUpdateLog('info', `统一更新下载已取消: version=${expectedVersion}`);
        if (updateDownloadTaskIdRef.current !== taskId) return;
        setUpdateRetryStatus(t('update_notification.updateCancelled', '已取消更新'));
        setUpdateDownloadError('');
        setUpdateErrorDetails('');
        return;
      }

      console.error('[App] Shared update download failed:', error);
      writeUpdateLog('error', `统一更新下载失败: error=${sanitizeUpdaterErrorMessage(error)}`);
      setUpdateRetryStatus('');
      setUpdateDownloadError(
        t('update_notification.autoUpdateFailedAfterRetries', {
          count: Math.max(usedAttempts, 1),
        }),
      );
      setUpdateErrorDetails(sanitizeUpdaterErrorMessage(error));
      setUpdateAction({
        state: 'available',
        version: expectedVersion,
        progress: 0,
        requiresInstall: true,
      });
      throw error;
    } finally {
      if (updateDownloadTaskIdRef.current === taskId && updateDownloadOwnerRef.current === 'shared') {
        updateDownloadOwnerRef.current = 'none';
      }
    }
  }, [closeUpdaterHandle, runUpdaterCheck, t, writeUpdateLog]);

  runSharedUpdateDownloadRef.current = runSharedUpdateDownload;

  const cancelUpdateDownload = useCallback(async () => {
    if (updateAction.state !== 'downloading') {
      return;
    }
    if (updateDownloadOwnerRef.current !== 'shared') {
      writeUpdateLog('info', '当前下载任务不支持取消（非统一更新任务）');
      return;
    }

    const version = updateAction.version;
    updateCancelRequestedRef.current = true;
    updateDownloadTaskIdRef.current += 1;
    setUpdateRetryStatus('');
    setUpdateDownloadError('');
    setUpdateErrorDetails('');

    const active = activeUpdateDownloadRef.current;
    if (active) {
      await closeUpdaterHandle(active);
      activeUpdateDownloadRef.current = null;
    }

    if (version) {
      setUpdateAction({
        state: 'available',
        version,
        progress: 0,
        requiresInstall: true,
      });
    } else {
      setUpdateAction({
        state: 'hidden',
        version: null,
        progress: 0,
        requiresInstall: true,
      });
    }
    updateDownloadOwnerRef.current = 'none';
    writeUpdateLog('info', `用户取消统一更新下载: version=${version || 'unknown'}`);
  }, [closeUpdaterHandle, updateAction.state, updateAction.version, writeUpdateLog]);

  const handleUpdatePrimaryAction = useCallback(async () => {
    updatePromptPolicyRef.current.openManual();
    if (updateAction.state === 'downloading') {
      openUpdateNotificationDetails();
      return;
    }
    if (updateAction.state === 'authorizing' || updateAction.state === 'installing') {
      return;
    }

    if (updateAction.state === 'ready') {
      try {
        await handleApplyPendingUpdate();
      } catch (error) {
        console.error('[App] Update restart failed:', error);
        writeUpdateLog('error', `更新重启失败: error=${sanitizeUpdaterErrorMessage(error)}`);
        openUpdateNotificationDetails();
      }
      return;
    }

    if (updateAction.state !== 'available' || !updateAction.version) {
      return;
    }

    const expectedVersion = updateAction.version;
    const runtimeInfo = await loadUpdateRuntimeInfo();
    const linuxManagedUpdate = runtimeInfo?.platform === 'linux'
      && runtimeInfo.linux_managed_install_supported;
    const inAppUpdateSupported = canInstallUpdateInAppForRuntime(runtimeInfo, isLinux || isWindowsPlatform());

    if (!inAppUpdateSupported) {
      const downloadUrl =
        (updateNotificationInfo?.latest_version === expectedVersion
          ? updateNotificationInfo.download_url
          : '')
        || resolveUpdaterDownloadUrl(expectedVersion, undefined, runtimeInfo?.windows_portable);
      writeUpdateLog(
        'info',
        `当前安装方式(${runtimeInfo?.platform || 'unknown'})不支持应用内更新，改为打开手动下载链接: version=${expectedVersion}`,
      );
      try {
        await openUrl(downloadUrl);
      } catch {
        window.open(downloadUrl, '_blank');
      }
      closeUpdateNotification();
      return;
    }

    try {
      if (linuxManagedUpdate) {
        await runLinuxManagedUpdate(expectedVersion);
      } else {
        await runSharedUpdateDownload(expectedVersion);
      }
    } catch (error) {
      console.error('[App] Update download failed:', error);
      writeUpdateLog('error', `更新下载失败: error=${sanitizeUpdaterErrorMessage(error)}`);
      openUpdateNotificationDetails();
    }
  }, [
    closeUpdateNotification,
    handleApplyPendingUpdate,
    isLinux,
    loadUpdateRuntimeInfo,
    openUpdateNotificationDetails,
    runLinuxManagedUpdate,
    runSharedUpdateDownload,
    updateAction,
    updateNotificationInfo,
    writeUpdateLog,
  ]);

  const handleQuickUpdateActionClick = useCallback(() => {
    const shouldOpenUpdateDetails = updateAction.state !== 'hidden'
      && (
        updateRemindersEnabled
        || updateAction.state === 'downloading'
        || updateAction.state === 'authorizing'
        || updateAction.state === 'installing'
        || updateAction.state === 'ready'
      );

    if (!shouldOpenUpdateDetails) {
      if (versionJumpInfo) {
        (
          window as Window & {
            __agtoolsVersionJumpModalRequestedAt?: number;
          }
        ).__agtoolsVersionJumpModalRequestedAt = performance.now();
        setShowVersionJumpNotification(true);
      }
      return;
    }

    if (updateAction.state === 'installing') {
      return;
    }

    openUpdateNotificationDetails();
  }, [openUpdateNotificationDetails, updateAction.state, updateRemindersEnabled, versionJumpInfo]);

  const handleSkipUpdateVersion = useCallback(async () => {
    const targetVersion = updateNotificationInfo?.latest_version;
    if (!targetVersion) {
      return;
    }
    setUpdateSkipError('');
    try {
      await patchUpdateSettings({ skippedVersion: targetVersion });
      const pendingUpdate = pendingSilentUpdateRef.current;
      if (pendingUpdate && pendingUpdate.version === targetVersion) {
        await closeUpdaterHandle(pendingUpdate);
        pendingSilentUpdateRef.current = null;
      }
      writeUpdateLog('info', `用户跳过更新版本: version=${targetVersion}`);
      setUpdateAction((prev) => {
        if (
          prev.version === targetVersion
          && (prev.state === 'available' || prev.state === 'downloading' || prev.state === 'ready')
        ) {
          return {
            state: 'hidden',
            version: null,
            progress: 0,
            requiresInstall: true,
          };
        }
        return prev;
      });
      updatePromptPolicyRef.current.close();
      setShowUpdateNotification(false);
      setUpdateNotificationInfo(null);
      setUpdateRetryStatus('');
      setUpdateDownloadError('');
      setUpdateErrorDetails('');
      setSilentUpdateVersion(null);
      updateDownloadOwnerRef.current = 'none';
      setUpdateSkipError('');
    } catch (error) {
      console.error('[App] Failed to skip update version:', error);
      setUpdateSkipError(
        t('update_notification.skipFailed', {
          error: sanitizeUpdaterErrorMessage(error),
        }),
      );
      writeUpdateLog('error', `跳过更新版本失败: error=${sanitizeUpdaterErrorMessage(error)}`);
    }
  }, [closeUpdaterHandle, t, updateNotificationInfo, writeUpdateLog]);

  useEffect(() => {
    return () => {
      const pendingUpdate = pendingSilentUpdateRef.current;
      if (pendingUpdate) {
        void pendingUpdate.close();
        pendingSilentUpdateRef.current = null;
      }
      const activeUpdate = activeUpdateDownloadRef.current;
      if (activeUpdate) {
        void activeUpdate.close();
        activeUpdateDownloadRef.current = null;
      }
    };
  }, []);
  // Check for updates on startup
  useEffect(() => {
    if (!updateRuntimeInfoLoaded) {
      return;
    }

    const UPDATE_POLL_INTERVAL_MS = 60 * 60 * 1000;
    let intervalId: number | undefined;

    const checkUpdates = async (trigger: 'startup' | 'hourly') => {
      if (updateCheckInFlightRef.current
        || updateDownloadOwnerRef.current !== 'none'
        || pendingSilentUpdateRef.current) {
        writeUpdateLog('info', `${trigger === 'startup' ? '启动' : '每小时轮询'}更新检查跳过：已有检查、下载或待安装更新`);
        return;
      }
      updateCheckInFlightRef.current = true;
      const triggerLabel = trigger === 'startup' ? '启动' : '每小时轮询';
      const updateFlowStartedAt = performance.now();
      try {
        console.log(`[App] ${triggerLabel} update check triggered.`);
        console.log(`[StartupPerf][UpdateCheck] ${triggerLabel} update check started`);
        writeUpdateLog('info', `${triggerLabel}触发自动更新检查流程`);

        const runtimeInfo = await loadUpdateRuntimeInfo();
        if (runtimeInfo?.updater_configured === false) {
          writeUpdateLog('info', '当前构建未配置自动更新端点，跳过自动更新检查');
          return;
        }
        if (runtimeInfo?.external_network_enabled === false) {
          writeUpdateLog('info', '已关闭外部联网，跳过自动更新检查');
          return;
        }

        const settingsInvokeStartedAt = performance.now();
        const preferenceRevision = updatePromptPolicyRef.current.revision;
        const settings = await getUpdateSettings();
        const settingsInvokeElapsed = performance.now() - settingsInvokeStartedAt;
        console.log(
          `[StartupPerf][UpdateCheck] get_update_settings completed in ${settingsInvokeElapsed.toFixed(2)}ms`,
        );
        const autoCheck = settings.auto_check;
        const autoInstall = settings.auto_install;
        const remindOnUpdate = settings.remind_on_update;
        applyUpdateReminderPreference(remindOnUpdate, preferenceRevision);
        const skippedVersion = settings.skipped_version;
        writeUpdateLog(
          'info',
          `读取更新设置: auto_check=${autoCheck}, auto_install=${autoInstall}, remind_on_update=${remindOnUpdate}`,
        );
        if (!autoCheck) {
          writeUpdateLog('info', '用户已关闭自动检查更新，跳过本次检查');
          return;
        }

        const linuxManagedUpdate = runtimeInfo?.platform === 'linux'
          && runtimeInfo.linux_managed_install_supported;
        const inAppUpdateSupported = canInstallUpdateInAppForRuntime(runtimeInfo, isLinux || isWindowsPlatform());

        let preparedUpdateInfo: UpdateInfo | null = null;
        try {
          const checkStartedAt = performance.now();
          const update = await retryWithBackoff(
            async () => runUpdaterCheck(runtimeInfo),
            {
              delaysMs: UPDATE_CHECK_RETRY_DELAYS_MS,
              shouldRetry: isRetryableUpdaterError,
              onRetry: ({ retryIndex, totalRetries, delayMs, error }) => {
                const compactError = sanitizeUpdaterErrorMessage(error);
                console.warn(
                  `[App] Background update check failed, retrying (${retryIndex}/${totalRetries}) in ${delayMs}ms:`,
                  error,
                );
                writeUpdateLog(
                  'warn',
                  `后台更新检查失败，准备重试(${retryIndex}/${totalRetries})，delay=${delayMs}ms，error=${compactError}`,
                );
              },
            },
          );
          console.log(
            `[StartupPerf][UpdateCheck] runUpdaterCheck completed in ${(performance.now() - checkStartedAt).toFixed(2)}ms; hasUpdate=${Boolean(update)}`,
          );
          if (updateDownloadOwnerRef.current !== 'none' || pendingSilentUpdateRef.current) {
            await closeUpdaterHandle(update);
            return;
          }

          if (update) {
            if (skippedVersion && update.version === skippedVersion) {
              console.log('[App] Update skipped by user, ignoring:', update.version);
              writeUpdateLog('info', `检测到新版本但已跳过: version=${update.version}`);
              await closeUpdaterHandle(update);
              setUpdateAction((prev) => {
                if (prev.state === 'available' && prev.version === update.version) {
                  return {
                    state: 'hidden',
                    version: null,
                    progress: 0,
                    requiresInstall: true,
                  };
                }
                return prev;
              });
            } else {
              preparedUpdateInfo = await prepareUpdateNotificationInfo(update);
              if (updateDownloadOwnerRef.current !== 'none' || pendingSilentUpdateRef.current) {
                await closeUpdaterHandle(update);
                return;
              }
              setUpdateNotificationInfo(preparedUpdateInfo);
              handleUpdateCheckResult({
                source: 'auto',
                status: 'has_update',
                currentVersion: preparedUpdateInfo.current_version,
                latestVersion: preparedUpdateInfo.latest_version,
              });

              // Immediately prompt when remind_on_update is enabled (default true),
              // without depending on disconnected remote config updatePromptMode.
              const openedPrompt = openAutomaticUpdatePrompt(update.version, 'popup');
              writeUpdateLog(
                'info',
                openedPrompt
                  ? `检测到新版本，已自动提示更新: version=${update.version}`
                  : `检测到新版本，已在顶栏显示更新入口: version=${update.version}`,
              );

              if (autoInstall && inAppUpdateSupported && !linuxManagedUpdate) {
                console.log('[App] Update found, downloading in background by default...');
                writeUpdateLog('info', `检测到新版本，默认后台自动下载: version=${update.version}`);
                const silentDownloadStartedAt = performance.now();
                await runSharedUpdateDownload(update.version, update);
                console.log(
                  `[StartupPerf][UpdateCheck] background update download finished in ${(performance.now() - silentDownloadStartedAt).toFixed(2)}ms; version=${update.version}`,
                );
              } else {
                await closeUpdaterHandle(update);
                if (autoInstall && linuxManagedUpdate) {
                  writeUpdateLog(
                    'info',
                    `Linux 包管理安装(${runtimeInfo?.linux_install_kind || 'unknown'})跳过自动静默下载，保留一键安装入口`,
                  );
                } else if (autoInstall && !inAppUpdateSupported) {
                  writeUpdateLog(
                    'info',
                    `当前安装方式(${runtimeInfo?.platform || 'unknown'})不支持应用内自动下载，保留手动下载入口`,
                  );
                }
              }
            }
          } else {
            console.log('[App] No update available.');
            writeUpdateLog('info', '更新检查完成：当前已是最新版本');
            setUpdateRetryStatus('');
            setUpdateDownloadError('');
            setUpdateErrorDetails('');
            setUpdateAction((prev) => {
              if (prev.state === 'ready') {
                return prev;
              }
              return {
                state: 'hidden',
                version: null,
                progress: 0,
                requiresInstall: true,
              };
            });
          }
        } catch (err) {
          console.error('[App] Background update check/download failed:', err);
          if (updateDownloadOwnerRef.current !== 'none' || pendingSilentUpdateRef.current) return;
          if (preparedUpdateInfo) {
            setUpdateNotificationInfo(preparedUpdateInfo);
            setUpdateAction({
              state: 'available',
              version: preparedUpdateInfo.latest_version,
              progress: 0,
              requiresInstall: true,
            });
            writeUpdateLog(
              'error',
              `后台自动下载失败，保留更新入口供重试或手动下载: error=${sanitizeUpdaterErrorMessage(err)}`,
            );
          } else {
            writeUpdateLog(
              'warn',
              `后台更新检查失败，跳过弹窗: error=${sanitizeUpdaterErrorMessage(err)}`,
            );
          }
        }

        const updateLastCheckStartedAt = performance.now();
        await recordLastCheck();
        console.log(
          `[StartupPerf][UpdateCheck] update_last_check_time completed in ${(performance.now() - updateLastCheckStartedAt).toFixed(2)}ms`,
        );
        writeUpdateLog('info', '已更新 last_check_time，结束本次更新检查流程');
        console.log('[App] Update check cycle completed.');
        console.log(
          `[StartupPerf][UpdateCheck] ${triggerLabel} update check completed in ${(performance.now() - updateFlowStartedAt).toFixed(2)}ms`,
        );
      } catch (error) {
        console.error('Failed to check update settings:', error);
        console.error(
          `[StartupPerf][UpdateCheck] ${triggerLabel} update check failed after ${(performance.now() - updateFlowStartedAt).toFixed(2)}ms:`,
          error,
        );
        writeUpdateLog('error', `更新检查流程异常中断: error=${sanitizeUpdaterErrorMessage(error)}`);
      } finally {
        updateCheckInFlightRef.current = false;
      }
    };

    void checkUpdates('startup');
    intervalId = window.setInterval(() => {
      void checkUpdates('hourly');
    }, UPDATE_POLL_INTERVAL_MS);
    return () => {
      if (intervalId !== undefined) {
        window.clearInterval(intervalId);
      }
    };
  }, [
    applyUpdateReminderPreference,
    closeUpdaterHandle,
    handleUpdateCheckResult,
    isLinux,
    loadUpdateRuntimeInfo,
    openAutomaticUpdatePrompt,
    prepareUpdateNotificationInfo,
    runSharedUpdateDownload,
    runUpdaterCheck,
    updateRuntimeInfoLoaded,
    writeUpdateLog,
  ]);

  // Version jump detection (post-update changelog)
  useEffect(() => {
    const detectVersionJump = async () => {
      const versionJumpStartedAt = performance.now();
      try {
        console.log('[StartupPerf][VersionJump] detection started');
        const versionJumpInvokeStartedAt = performance.now();
        const jumpInfo = await localizedVersionJump(checkVersionJump());
        console.log(
          `[StartupPerf][VersionJump] check_version_jump completed in ${(performance.now() - versionJumpInvokeStartedAt).toFixed(2)}ms; hasJump=${Boolean(jumpInfo)}`,
        );
        if (jumpInfo) {
          console.log('[App] Version jump detected:', jumpInfo.previous_version, '->', jumpInfo.current_version);
          (
            window as Window & {
              __agtoolsVersionJumpModalRequestedAt?: number;
            }
          ).__agtoolsVersionJumpModalRequestedAt = performance.now();
          setVersionJumpInfo(jumpInfo);
          setShowVersionJumpNotification(true);
          requestAnimationFrame(() => {
            console.log(
              `[StartupPerf][VersionJump] first frame after opening version jump modal in ${(performance.now() - versionJumpStartedAt).toFixed(2)}ms`,
            );
          });
        }
        console.log(
          `[StartupPerf][VersionJump] detection finished in ${(performance.now() - versionJumpStartedAt).toFixed(2)}ms`,
        );
      } catch (error) {
        console.error('Failed to check version jump:', error);
        console.error(
          `[StartupPerf][VersionJump] detection failed after ${(performance.now() - versionJumpStartedAt).toFixed(2)}ms:`,
          error,
        );
      }
    };

    const timer = setTimeout(detectVersionJump, 1000);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    const handleUpdateRequest = (event: Event) => {
      const detail = (event as CustomEvent<{ source?: UpdateCheckSource }>).detail;
      // Automatic checks use the background flow and its local-preference gate.
      if (detail?.source !== 'manual') return;
      void runModalUpdateCheck('manual');
    };
    window.addEventListener('update-check-requested', handleUpdateRequest as EventListener);
    return () => {
      window.removeEventListener('update-check-requested', handleUpdateRequest as EventListener);
    };
  }, [runModalUpdateCheck]);

  useEffect(() => {
    return subscribeTauriEvent<LinuxUpdateProgressPayload>('update://linux-progress', (event) => {
      setUpdateAction((prev) => linuxUpdateProgress(prev, event.payload));
    }, { target: 'main' });
  }, []);
  const shouldRenderUpdateNotification = showUpdateNotification
    || (updateRemindersEnabled && updateAction.state !== 'hidden');
  const notifications = (
    <>
      {/* 更新通知：活跃状态时保持挂载，关闭后继续保留当前更新状态 */}
      {shouldRenderUpdateNotification && (
        <div style={showUpdateNotification ? undefined : { display: 'none' }}>
        <Suspense fallback={null}>
          <UpdateNotification
            key={updateNotificationKey}
            updateInfo={updateNotificationInfo}
            visible={showUpdateNotification}
            checking={updateNotificationChecking}
            onRestartUpdate={handleApplyPendingUpdate}
            actionState={updateAction.state}
            actionVersion={updateAction.version}
            actionProgress={updateAction.progress}
            requiresInstall={updateAction.requiresInstall}
            manualDownloadOnly={!canInstallUpdateInApp}
            debPackagePath={updateAction.debPackagePath}
            actionRetryStatus={updateRetryStatus}
            actionError={updateDownloadError}
            actionErrorDetails={updateErrorDetails}
            skipError={updateSkipError}
            onPrimaryAction={handleUpdatePrimaryAction}
            onCancelUpdate={isLinuxManagedUpdate ? undefined : cancelUpdateDownload}
            onSkipUpdate={handleSkipUpdateVersion}
            onClose={closeUpdateNotification}
          />
        </Suspense>
        </div>
      )}
      {/* 版本跳跃通知（更新后首次启动） */}
      {versionJumpInfo && (
        <Suspense fallback={null}>
          {showVersionJumpNotification && (
            <VersionJumpNotification
              info={versionJumpInfo}
              onClose={() => {
                setShowVersionJumpNotification(false);
                setVersionJumpInfo(null);
              }}
            />
          )}
        </Suspense>
      )}
    </>
  );
  return { updateAction, updateRemindersEnabled, handleQuickUpdateActionClick, notifications };
}
