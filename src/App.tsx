import { displayError } from './utils/displayError';
import { readMainWindowPreferences } from './services/mainWindowPreferences';
import { CLI_PATH_LABELS, isCliPathApp, readCliLaunchPath, saveCliLaunchPath } from './utils/cliLaunchPath';
import { checkAcpRuntime } from './components/codex/AcpRuntimeHelp';
import { APP_PATH_LABELS, INSTANCE_START_COMMANDS, LAUNCH_ONLY_COMMANDS, isLaunchPathApp, readMissingLaunchPathApp } from './utils/appLaunchPath';
import { useWorkbuddyAiAccountStore } from './stores/useWorkbuddyAiAccountStore';
import { useZcodeAccountStore } from './stores/useZcodeAccountStore';
import { useT3codeAccountStore } from './stores/useT3codeAccountStore';
import { AppBackground } from './components/AppBackground';
import { SongsongShell } from './components/shell/SongsongShell';
import { SongsongHomePage } from './pages/SongsongHomePage';
import { CodexPathRecoveryDialog } from './components/codex/CodexPathRecoveryDialog';
import { recoverLegacyCodexPath } from './utils/codexPathRecoveryEvents';
import { subscribeTauriEvent } from "./utils/tauriEventListener";
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import './App.css';
import { getVersion } from '@tauri-apps/api/app';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useTranslation } from 'react-i18next';
import { VisibleBootPage } from './components/BootReadyMarker';
import { GlobalModal } from './components/GlobalModal';
import { AntigravityRecoveryDialog } from './components/antigravity/AntigravityRecoveryDialog';
import { WindowsOperationDialog } from './components/WindowsOperationDialog';
import { CodexSwitchProgressModal } from './components/CodexSwitchProgressModal';
import { CodexCliDaemonNotice } from './components/CodexCliDaemonNotice';
import {
  isPageSupportedInRemoteEnvironment,
  LOCAL_ENVIRONMENT_ID,
  useRemoteEnvironmentStore,
} from './stores/useRemoteEnvironmentStore';
import type { LogViewerMode } from './components/LogViewerModal';
import { useMainWindowNavigation } from './hooks/useMainWindowNavigation';
import { isPageAvailable, type Page } from './types/navigation';
import { SongsongAccountVaultPage } from './pages/SongsongAccountVaultPage';
import { isPlatformAvailable, type PlatformId } from './types/platform';
import { isPrivacyModeEnabledByDefault, maskSensitiveValue } from './utils/privacy';
import { useAutoRefresh } from './hooks/useAutoRefresh';
import { listenForCodebuddyRateLimitQueries } from './utils/workbuddyLogLimits';
import { useCodexQuotaSync } from './hooks/useCodexQuotaSync';
import { useCodebuddyCnAccountSync } from './hooks/useCodebuddyCnAccountSync';
import { useGlobalModal } from './hooks/useGlobalModal';
import { changeLanguage, getCurrentLanguage, localizedVersionJump, normalizeLanguage, syncLanguage } from './i18n';
import { refreshAfterAntigravityDeletion, useAccountStore } from './stores/useAccountStore';
import { useAgentTreeStore } from './stores/useAgentTreeStore';
import { useCodexAccountStore } from './stores/useCodexAccountStore';
import { useClaudeAccountStore } from './stores/useClaudeAccountStore';
import { useGitHubCopilotAccountStore } from './stores/useGitHubCopilotAccountStore';
import { useWindsurfAccountStore } from './stores/useWindsurfAccountStore';
import { useKiroAccountStore } from './stores/useKiroAccountStore';
import { useCursorAccountStore } from './stores/useCursorAccountStore';
import { useGrokAccountStore } from './stores/useGrokAccountStore';
import { useCodebuddyAccountStore } from './stores/useCodebuddyAccountStore';
import { useCodebuddyCnAccountStore } from './stores/useCodebuddyCnAccountStore';
import { formatQoderError } from './utils/qoderErrors';
import { useQoderAccountStore } from './stores/useQoderAccountStore';
import { useQoderCnAccountStore } from './stores/useQoderCnAccountStore';
import { useTraeAccountStore } from './stores/useTraeAccountStore';
import { useWorkbuddyAccountStore } from './stores/useWorkbuddyAccountStore';
import { useMinimaxCodeAccountStore } from './stores/useMinimaxCodeAccountStore';
import { useGeminiAccountStore } from './stores/useGeminiAccountStore';
import { useZedAccountStore } from './stores/useZedAccountStore';
import { antigravityAppPathTarget, getAntigravityRuntimeTarget, normalizeAntigravityRuntimeTarget, resolveAntigravityStartupTarget, setAntigravityRuntimeTarget } from './utils/antigravityRuntimeTarget';
import type { UpdateCheckResult, UpdateInfo } from './components/UpdateNotification';
import type {
  VersionJumpInfo, UpdateCheckSource,
  LinuxUpdateProgressPayload, UpdateAction,
} from './types/updater';
import type { RemoteUpdatePromptMode } from './types/remoteConfig';
import type { Update as UpdaterUpdate } from '@tauri-apps/plugin-updater';
import {
  parseUpdaterReleaseNotes, resolveUpdaterDownloadUrl,
} from './utils/updaterReleaseNotes';
import { savePendingUpdateNotes } from './services/localUpdateNotes';
import { initWakeupNotificationListener } from './utils/wakeupNotificationListener';
import { useAutoWarmupMonitor } from './hooks/useAutoWarmupMonitor';
import {
  createUpdaterCanceledError,
  isRetryableUpdaterError,
  isUpdaterCanceledError,
  retryWithBackoff,
  sanitizeUpdaterErrorMessage,
  UPDATE_CHECK_RETRY_DELAYS_MS,
  UPDATE_DOWNLOAD_RETRY_DELAYS_MS,
} from './utils/updaterRetry';
import { initializeAntigravityWakeupState } from './services/antigravityWakeupStateService';
import { UpdatePromptPolicy } from './utils/updatePromptPolicy';
import { createUpdaterDownloadProgress } from './utils/updaterDownloadProgress';
import { useUpdaterRuntime } from './hooks/useUpdaterRuntime';
import { canInstallUpdateInAppForRuntime, linuxUpdateProgress } from './utils/linuxUpdateProgress';
import {
  dispatchExternalProviderImportEvent,
  normalizeExternalProviderImportPayload,
  type ExternalProviderImportPayload,
} from './utils/externalProviderImport';
import { runAutoBackupCycle } from './services/scheduledBackupService';
import {
  hydrateUserMemory,
} from './utils/userMemory';
import {
  getWorkbuddyAutoCheckinConfigAsync,
  stageWorkbuddyAutoCheckinLegacyLogs,
} from './services/workbuddyAutoCheckinService';
import { getMinimaxCodeAutoCheckinConfigAsync } from './services/minimaxCodeAutoCheckinService';
import { getTraeAutoCheckinConfigAsync } from './services/traeAutoCheckinService';
import { prepareCodexLocalAccessForRestart } from './services/codexLocalAccessService';
import { applyReducedMotion } from './utils/reducedMotion';
import { initLocalTimeZone } from './utils/localTimeZone';
import { isCodexInstanceAccountConflict } from './utils/codexInstanceLaunchConflict';
import {
  resolveUpdateActionAfterApplyFailure,
  resolveUpdateApplyFailureMessage,
  shouldResetPendingUpdateOnApplyFailure,
  type UpdateApplyFailureStage,
} from './utils/updateApplyFailureMessage';
import {
  applyWebviewUiScale,
  isUiScaleResetKey,
  isUiScaleZoomInKey,
  isUiScaleZoomOutKey,
  normalizeUiScale,
  stepUiScale,
  UI_SCALE_DEFAULT,
} from './utils/uiScale';
import {
  ACCOUNTS_CHANGED_EVENT, CURRENT_ACCOUNT_CHANGED_EVENT,
  type AccountSyncEventPayload,
  emitAccountsChanged,
  emitActivePlatformFocus,
  isAntigravityDeletionRefresh,
  resolvePlatformIdFromPage,
} from './utils/accountSyncEvents';

const PrivacyShieldPage = lazy(() =>
  import('./pages/PrivacyShieldPage').then((module) => ({ default: module.PrivacyShieldPage })),
);
const ExtensionsHubPage = lazy(() =>
  import('./pages/ExtensionsHubPage').then((module) => ({ default: module.ExtensionsHubPage })),
);
const DataManagerPage = lazy(() =>
  import('./pages/DataManagerPage').then((module) => ({ default: module.DataManagerPage })),
);
const AgentProfileInsightsPage = lazy(() =>
  import('./pages/AgentProfileInsightsPage').then((module) => ({
    default: module.AgentProfileInsightsPage,
  })),
);
const SongsongSettingsPage = lazy(() =>
  import('./pages/SongsongSettingsPage').then((module) => ({
    default: module.SongsongSettingsPage,
  })),
);
const PlatformLayoutModal = lazy(() =>
  import('./components/PlatformLayoutModal').then((module) => ({
    default: module.PlatformLayoutModal,
  })),
);
const UpdateNotification = lazy(() =>
  import('./components/UpdateNotification').then((module) => ({ default: module.UpdateNotification })),
);
const VersionJumpNotification = lazy(() =>
  import('./components/VersionJumpNotification').then((module) => ({ default: module.VersionJumpNotification })),
);
const CloseConfirmDialog = lazy(() =>
  import('./components/CloseConfirmDialog').then((module) => ({ default: module.CloseConfirmDialog })),
);
const LogViewerModal = lazy(() =>
  import('./components/LogViewerModal').then((module) => ({ default: module.LogViewerModal })),
);

import { MissingAppPathDialog } from './app/windows/MissingAppPathDialog';
import { ClientInitializationStatus } from './components/ClientInitializationStatus';
import {
  ACTIVE_PAGE_STORAGE_KEY,
  EXTERNAL_IMPORT_DEDUPE_WINDOW_MS,
  buildExternalImportDedupeKey,
  getQuotaAlertPlatformLabel,
  getQuotaAlertQuickSettingsType,
  getQuotaAlertTargetPage,
  getTraeAppPath,
  isClaudeWindowsAppLaunchTarget,
  isTraePlatformApp,
  isVersionLowerThan,
  isWindowsPlatform,
  normalizeQuotaAlertPlatform,
  normalizeStartupPagePreference,
  normalizeStoredActivePage,
  triggerPageRefreshButton,
  type AppLaunchCandidate,
  type AppPathMissingDetail,
  type GeneralConfig,
  type QuotaAlertPayload,
  type QuotaAlertPlatform,
  type WakeupTaskResultPayload,
} from './app/navigation/pageRouting';

function MainApp() {
  const { t, i18n } = useTranslation();
  const isLinux = /^linux\b/i.test(navigator.platform);
  const selectedAgent = useAgentTreeStore((state) => state.selectedAgent);

  const [page, setCurrentPage] = useState<Page>(() => {
    try {
      const saved = normalizeStoredActivePage(localStorage.getItem(ACTIVE_PAGE_STORAGE_KEY));
      if (saved) {
        return saved;
      }
      localStorage.removeItem(ACTIVE_PAGE_STORAGE_KEY);
    } catch {}
    return 'dashboard';
  });
  const applyStartupPreference = useCallback((preference?: string) => {
    const preferred = normalizeStartupPagePreference(preference);
    const antigravityTarget = resolveAntigravityStartupTarget(preference);
    if (antigravityTarget) setAntigravityRuntimeTarget(antigravityTarget);
    if (preferred !== 'last') setCurrentPage(preferred);
  }, []);
  const setPage = useMainWindowNavigation(setCurrentPage, applyStartupPreference);
  const isCodexSuitePage = page === 'codex' || page === 'codex-api-service' || page === 'model-providers';
  const [codexSuiteKeepAlive, setCodexSuiteKeepAlive] = useState(isCodexSuitePage);
  const shouldMountCodexSuite = isCodexSuitePage || codexSuiteKeepAlive;
  void shouldMountCodexSuite;

  useEffect(() => {
    if (isCodexSuitePage) {
      setCodexSuiteKeepAlive(true);
    }
  }, [isCodexSuitePage]);

  useEffect(() => {
    const ensureMounted = () => setCodexSuiteKeepAlive(true);
    window.addEventListener('codex-suite-ensure-mounted', ensureMounted);
    return () => {
      window.removeEventListener('codex-suite-ensure-mounted', ensureMounted);
    };
  }, []);

  useEffect(() => {
    void import('./services/mfaRecoveryService')
      .then(({ startMfaRecovery }) => startMfaRecovery())
      .then(() => import('./services/apiKeyFunVault'))
      .then(({ initializeApiKeyFunVault }) => initializeApiKeyFunVault())
      .catch(() => console.warn('[Storage] Could not initialize saved credentials'));
    void hydrateUserMemory().catch(error => console.warn('[User memory]', error));
    void import('./stores/useSelfPrivacyStore')
      .then(({ useSelfPrivacyStore }) => useSelfPrivacyStore.getState().hydrateConsentFromBackend())
      .catch(error => console.warn('[Privacy consent]', error));
  }, []);

  useEffect(() => {
    try {
      const normalized = normalizeStoredActivePage(page);
      if (normalized) {
        localStorage.setItem(ACTIVE_PAGE_STORAGE_KEY, normalized);
      } else {
        localStorage.removeItem(ACTIVE_PAGE_STORAGE_KEY);
        setCurrentPage('dashboard');
      }
    } catch (e) {
      console.warn('Failed to save active page to localStorage:', e);
    }
  }, [page]);

  // 冷启动：根据用户配置自动恢复 Codex 代理接管状态
  useEffect(() => {
    void useCodexAccountStore.getState().restoreActiveTakeoverIfNeeded();
  }, []);

  // 主窗口切到某平台页（如 Grok）时，同步悬浮窗/菜单栏当前平台，避免一直停在默认 antigravity
  useEffect(() => {
    const platformId = resolvePlatformIdFromPage(page);
    if (!platformId) {
      return;
    }
    void emitActivePlatformFocus({
      platformId,
      page,
      reason: 'main-window-page',
    });
  }, [page]);
  const [showUpdateNotification, setShowUpdateNotification] = useState(false);
  const [updateNotificationKey, setUpdateNotificationKey] = useState(0);
  const [closeDialogTrayVisible, setCloseDialogTrayVisible] = useState<boolean | null>(null);
  const [logViewerMode, setLogViewerMode] = useState<LogViewerMode>('closed');
  const [showPlatformLayoutModal, setShowPlatformLayoutModal] = useState(false);
  const [platformLayoutRequestedGroupId, setPlatformLayoutRequestedGroupId] = useState<string | null>(null);
  const [appPathMissing, setAppPathMissing] = useState<AppPathMissingDetail | null>(null);
  const appPathRequests = useRef<AppPathMissingDetail[]>([]);
  const advanceAppPathRequest = () => {
    appPathRequests.current.shift();
    setAppPathMissing(appPathRequests.current[0] ?? null);
  };
  const antigravityRecoveryTarget = normalizeAntigravityRuntimeTarget(appPathMissing?.retry?.runtimeTarget);
  const antigravityRecoveryApp = antigravityAppPathTarget(normalizeAntigravityRuntimeTarget(
    appPathMissing?.pathRuntimeTarget ?? antigravityRecoveryTarget,
  ));
  const [appPathSetting, setAppPathSetting] = useState(false);
  const [appPathDetecting, setAppPathDetecting] = useState(false);
  const [appPathDraft, setAppPathDraft] = useState('');
  const [appLaunchCandidates, setAppLaunchCandidates] = useState<AppLaunchCandidate[]>([]);
  const [appPathActionError, setAppPathActionError] = useState('');
  const [appPathScanError, setAppPathScanError] = useState('');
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
  const externalImportHandledAtRef = useRef<Map<string, number>>(new Map());
  const { showModal, closeModal } = useGlobalModal();
  const trayRefreshInFlightRef = useRef(false);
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
  }, [ensureExternalImportVersionCompatible]);
  
  // 启用自动刷新 hook
  useAutoRefresh();
  useCodexQuotaSync();
  useCodebuddyCnAccountSync();
  useAutoWarmupMonitor();
  useEffect(listenForCodebuddyRateLimitQueries, []);

  // 初始化唤醒通知监听器
  useEffect(() => {
    initWakeupNotificationListener();
  }, []);

  useEffect(() => {
    let disposed = false;

    const syncLanguageFromConfig = async (event?: Event) => {
      try {
        const nextLanguage = await syncLanguage(
          readMainWindowPreferences(event).then(config => disposed ? '' : config.language),
        );
        if (disposed || !nextLanguage) {
          return;
        }
        window.dispatchEvent(
          new CustomEvent('general-language-updated', { detail: { language: nextLanguage } }),
        );
      } catch (error) {
        console.error('Failed to sync language config:', error);
      }
    };

    void syncLanguageFromConfig();
    void initLocalTimeZone();
    window.addEventListener('config-updated', syncLanguageFromConfig);
    return () => {
      disposed = true;
      window.removeEventListener('config-updated', syncLanguageFromConfig);
    };
  }, []);

  useEffect(() => {
    const handleRefreshShortcut = (event: KeyboardEvent) => {
      const isRefreshKey = event.key.toLowerCase() === 'r';
      const isWindowsF5 = isWindowsPlatform() && event.key === 'F5';
      const hasMainModifier = event.metaKey || event.ctrlKey;
      const matchMainRefresh = isRefreshKey && hasMainModifier && !event.altKey && !event.shiftKey;
      const matchWindowsRefresh = isWindowsF5 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      if ((!matchMainRefresh && !matchWindowsRefresh) || event.repeat) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      triggerPageRefreshButton();
    };

    window.addEventListener('keydown', handleRefreshShortcut, true);
    return () => {
      window.removeEventListener('keydown', handleRefreshShortcut, true);
    };
  }, []);

  // ⌘+/⌘-（Windows/Linux: Ctrl+/Ctrl-）步进界面缩放；⌘0 / Ctrl+0 重置。
  useEffect(() => {
    let disposed = false;
    let currentScale = UI_SCALE_DEFAULT;
    let saveTimer: number | null = null;
    let pendingScale: number | null = null;
    let saveQueue: Promise<void> = Promise.resolve();

    let latestRead = 0;
    const loadCurrentScale = async (event?: Event) => {
      const request = ++latestRead;
      try {
        const config = await readMainWindowPreferences(event);
        if (disposed || request !== latestRead) return;
        currentScale = normalizeUiScale(config.ui_scale);
      } catch (error) {
        console.error('Failed to load UI scale for shortcuts:', error);
      }
    };

    const persistScale = (scale: number) => {
      pendingScale = scale;
      if (saveTimer !== null) {
        window.clearTimeout(saveTimer);
      }
      saveTimer = window.setTimeout(() => {
        saveTimer = null;
        const toSave = pendingScale;
        pendingScale = null;
        if (toSave == null) return;
        saveQueue = saveQueue
          .catch(() => undefined)
          .then(async () => {
            if (disposed) return;
            try {
              await invoke('patch_general_config', {
                updates: { ui_scale: toSave },
              });
              window.dispatchEvent(new Event('config-updated'));
            } catch (error) {
              console.error('Failed to save UI scale:', error);
            }
          });
      }, 250);
    };

    const handleZoomShortcut = (event: KeyboardEvent) => {
      const hasMainModifier = event.metaKey || event.ctrlKey;
      if (!hasMainModifier || event.altKey) {
        return;
      }

      const zoomIn = isUiScaleZoomInKey(event);
      const zoomOut = isUiScaleZoomOutKey(event);
      const reset = isUiScaleResetKey(event);
      if (!zoomIn && !zoomOut && !reset) {
        return;
      }
      // 重置不需要连发；放大缩小允许按住连按。
      if (reset && event.repeat) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      const nextScale = reset
        ? UI_SCALE_DEFAULT
        : stepUiScale(currentScale, zoomIn ? 1 : -1);
      if (nextScale === currentScale) {
        return;
      }
      ++latestRead;
      currentScale = nextScale;
      void applyWebviewUiScale(nextScale).catch((error) => {
        console.error('Failed to apply UI scale shortcut:', error);
      });
      persistScale(nextScale);
    };

    void loadCurrentScale();
    window.addEventListener('keydown', handleZoomShortcut, true);
    window.addEventListener('config-updated', loadCurrentScale);
    return () => {
      disposed = true;
      window.removeEventListener('keydown', handleZoomShortcut, true);
      window.removeEventListener('config-updated', loadCurrentScale);
      if (saveTimer !== null) {
        window.clearTimeout(saveTimer);
      }
    };
  }, []);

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

  const writeUpdateLog = useCallback((level: 'info' | 'warn' | 'error', message: string) => {
    void invoke('update_log', { level, message }).catch(() => {});
  }, []);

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

  const prepareCodexLocalAccessBeforeRelaunch = useCallback(async () => {
    setUpdateRetryStatus(
      t('update_notification.stoppingApiService', '正在关闭 API 服务...'),
    );
    try {
      const state = await prepareCodexLocalAccessForRestart();
      writeUpdateLog(
        'info',
        `应用重启前已关闭 Codex API 服务监听: enabled=${Boolean(state.collection?.enabled)}, running=${state.running}`,
      );
    } catch (error) {
      const compactError = sanitizeUpdaterErrorMessage(error);
      writeUpdateLog(
        'warn',
        `应用重启前关闭 Codex API 服务监听失败，将继续重启: error=${compactError}`,
      );
      setUpdateRetryStatus(
        t(
          'update_notification.stopApiServiceFailedContinue',
          'API 服务未正常关闭，将继续重启...',
        ),
      );
    }
  }, [t, writeUpdateLog]);

  const restoreCodexLocalAccessAfterRelaunchFailure = useCallback(async () => {
    await invoke('codex_local_access_resume_after_failed_update').catch((error) => {
      writeUpdateLog(
        'warn',
        `应用重启失败后恢复 Codex API 服务状态失败: error=${sanitizeUpdaterErrorMessage(error)}`,
      );
    });
  }, [writeUpdateLog]);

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
    invoke<{
      auto_check?: boolean;
      check_interval_hours?: number;
      auto_install?: boolean;
      last_run_version?: string;
      remind_on_update?: boolean;
      skipped_version?: string;
    }>('get_update_settings')
      .then((settings) => {
        if (cancelled) {
          return;
        }
        applyUpdateReminderPreference(settings?.remind_on_update ?? true, preferenceRevision);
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

        const settings = await invoke<{ auto_install?: boolean }>('get_update_settings').catch(() => null);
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
    let failureStage: UpdateApplyFailureStage = 'prepare';
    try {
      writeUpdateLog(
        'info',
        `用户点击立即重启应用更新: version=${targetVersion || 'unknown'}, install_before_restart=${shouldInstall}`,
      );
      setUpdateRetryStatus(
        t('update_notification.stoppingApiService', '正在关闭 API 服务...'),
      );
      setUpdateDownloadError('');
      setUpdateErrorDetails('');
      await prepareCodexLocalAccessBeforeRelaunch();
      failureStage = 'install';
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
      await invoke('relaunch_after_update');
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
      await restoreCodexLocalAccessAfterRelaunchFailure();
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
    prepareCodexLocalAccessBeforeRelaunch,
    restoreCodexLocalAccessAfterRelaunchFailure,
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
      await invoke('install_linux_update', {
        expectedVersion,
      });

      setUpdateAction({
        state: 'ready',
        version: expectedVersion,
        progress: 100,
        requiresInstall: false,
      });
      setUpdateRetryStatus(t('update_notification.installSuccess', '更新已安装，正在重启...'));
      setUpdateDownloadError('');
      setUpdateErrorDetails('');

      let relaunchStage: 'prepare' | 'relaunch' = 'prepare';
      try {
        await prepareCodexLocalAccessBeforeRelaunch();
        relaunchStage = 'relaunch';
        await invoke('relaunch_after_update');
      } catch (error) {
        const compactError = sanitizeUpdaterErrorMessage(error);
        console.error('[App] Linux managed update installed but relaunch failed:', error);
        writeUpdateLog(
          'error',
          `Linux 托管更新安装完成但重启失败: version=${expectedVersion}, error=${compactError}`,
        );
        setUpdateRetryStatus('');
        setUpdateDownloadError(
          relaunchStage === 'prepare'
            ? t('update_notification.stopApiServiceFailed', '无法关闭 API 服务，请先停用后重试。')
            : t('update_notification.restartRequiredAfterInstall', '更新已安装，请手动重启应用完成切换。'),
        );
        setUpdateErrorDetails(compactError);
        await restoreCodexLocalAccessAfterRelaunchFailure();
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
    prepareCodexLocalAccessBeforeRelaunch,
    restoreCodexLocalAccessAfterRelaunchFailure,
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
      await invoke('patch_update_settings', { skippedVersion: targetVersion });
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

  const openQuickSettingsForPlatform = useCallback((platform: QuotaAlertPlatform) => {
    const targetPage = getQuotaAlertTargetPage(platform);
    const targetType = getQuotaAlertQuickSettingsType(platform);
    closeModal();
    setPage(targetPage);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        window.dispatchEvent(new CustomEvent('quick-settings:open', { detail: { type: targetType } }));
      });
    });
  }, [closeModal]);

  useEffect(() => {
    let cleanup: (() => void) | null = null;
    let disposed = false;

    const syncWindowsTitlebar = (isDark: boolean) => {
      if (!isWindowsPlatform()) {
        return;
      }
      const backgroundColor = window
        .getComputedStyle(document.documentElement)
        .getPropertyValue('--bg-primary')
        .trim();
      void invoke('sync_main_window_theme', {
        isDark,
        backgroundColor: backgroundColor || null,
      }).catch(() => {});
    };

    const applyTheme = (newTheme: string): boolean => {
      const isDark = newTheme === 'system'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
        : newTheme === 'dark';
      document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
      return isDark;
    };

    const applyUiScale = async (rawScale?: number) => {
      try {
        await applyWebviewUiScale(rawScale);
      } catch (error) {
        console.error('Failed to apply UI scale:', error);
      }
    };

    const watchSystemTheme = () => {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      const handleChange = () => {
        const isDark = applyTheme('system');
        syncWindowsTitlebar(isDark);
      };

      if (mediaQuery.addEventListener) {
        mediaQuery.addEventListener('change', handleChange);
      } else {
        mediaQuery.addListener(handleChange);
      }

      return () => {
        if (mediaQuery.removeEventListener) {
          mediaQuery.removeEventListener('change', handleChange);
        } else {
          mediaQuery.removeListener(handleChange);
        }
      };
    };

    let latestRead = 0;
    const syncVisualConfig = async (event?: Event) => {
      const request = ++latestRead;
      try {
        const config = await readMainWindowPreferences(event);
        if (disposed || request !== latestRead) {
          return;
        }
        const isDark = applyTheme(config.theme);
        try {
          document.documentElement.setAttribute(
            'data-theme-color',
            (config.theme_color || 'default').trim() || 'default',
          );
        } catch {
          /* ignore */
        }
        syncWindowsTitlebar(isDark);
        applyReducedMotion(config.reduced_motion_enabled);
        void applyUiScale(config.ui_scale);
        cleanup?.();
        cleanup = null;
        if (config.theme === 'system') {
          cleanup = watchSystemTheme();
        }
      } catch (error) {
        console.error('Failed to load theme config:', error);
      }
    };

    void syncVisualConfig();
    window.addEventListener('config-updated', syncVisualConfig);

    return () => {
      disposed = true;
      window.removeEventListener('config-updated', syncVisualConfig);
      cleanup?.();
    };
  }, []);

  useEffect(() => {
    void initializeAntigravityWakeupState().catch((error) => {
      console.error('唤醒任务状态初始化失败:', error);
    });
  }, []);

  useEffect(() => {
    const AUTO_BACKUP_STARTUP_DELAY_MS = 5 * 60 * 1000;
    const AUTO_BACKUP_POLL_INTERVAL_MS = 60 * 60 * 1000;
    let startupTimerId: number | undefined;
    let intervalId: number | undefined;
    let inFlight = false;

    const checkAutoBackup = async () => {
      if (inFlight) {
        return;
      }
      inFlight = true;
      try {
        await runAutoBackupCycle();
      } catch (error) {
        console.warn('[AutoBackup] 定期备份执行失败:', error);
      } finally {
        inFlight = false;
      }
    };

    startupTimerId = window.setTimeout(() => {
      void checkAutoBackup();
      intervalId = window.setInterval(() => {
        void checkAutoBackup();
      }, AUTO_BACKUP_POLL_INTERVAL_MS);
    }, AUTO_BACKUP_STARTUP_DELAY_MS);

    return () => {
      if (startupTimerId !== undefined) {
        window.clearTimeout(startupTimerId);
      }
      if (intervalId !== undefined) {
        window.clearInterval(intervalId);
      }
    };
  }, []);

  // 启动时把可读的旧 WebView 签到配置交给后台调度器。
  useEffect(() => {
    void getWorkbuddyAutoCheckinConfigAsync();
    void stageWorkbuddyAutoCheckinLegacyLogs().catch(() => {});
    void getMinimaxCodeAutoCheckinConfigAsync();
    void getTraeAutoCheckinConfigAsync();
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
        const settings = await invoke<{
          auto_check?: boolean;
          check_interval_hours?: number;
          auto_install?: boolean;
          remind_on_update?: boolean;
          skipped_version?: string;
        }>('get_update_settings');
        const settingsInvokeElapsed = performance.now() - settingsInvokeStartedAt;
        console.log(
          `[StartupPerf][UpdateCheck] get_update_settings completed in ${settingsInvokeElapsed.toFixed(2)}ms`,
        );
        const autoCheck = settings?.auto_check ?? true;
        const autoInstall = settings?.auto_install ?? true;
        const remindOnUpdate = settings?.remind_on_update ?? true;
        applyUpdateReminderPreference(remindOnUpdate, preferenceRevision);
        const skippedVersion = (settings?.skipped_version ?? '').trim();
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
        await invoke('update_last_check_time');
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
        const jumpInfo = await localizedVersionJump(invoke<VersionJumpInfo | null>('check_version_jump'));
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
    return subscribeTauriEvent<string>('settings:language_changed', (event) => {
      const nextLanguage = normalizeLanguage(String(event.payload || ''));
      if (!nextLanguage || nextLanguage === getCurrentLanguage()) {
        return;
      }
      const request = new CustomEvent('general-language-sync-requested', {
        cancelable: true,
        detail: { language: nextLanguage },
      });
      if (!window.dispatchEvent(request)) {
        return;
      }
      void changeLanguage(nextLanguage);
      window.dispatchEvent(new CustomEvent('general-language-updated', { detail: { language: nextLanguage } }));
    });
  }, []);

  useEffect(() => {
    return subscribeTauriEvent<QuotaAlertPayload>('quota:alert', (event) => {
      const payload = event.payload;
      const currentAccountId = payload?.current_account_id || payload?.accountId;
      if (!payload || !currentAccountId) {
        return;
      }

      const privacyMode = isPrivacyModeEnabledByDefault();
      const platform = normalizeQuotaAlertPlatform(payload.platform);
      const platformLabel = getQuotaAlertPlatformLabel(platform, t);
      const currentEmail = payload.current_email || payload.email || '';
      const maskedCurrentEmail = maskSensitiveValue(currentEmail, privacyMode);
      const maskedRecommendedEmail = payload.recommended_email
        ? maskSensitiveValue(payload.recommended_email, privacyMode)
        : '';
      const hasRecommendation = Boolean(payload.recommended_account_id && payload.recommended_email);
      const lowModels = Array.isArray(payload.low_models) ? payload.low_models : [];
      const lowQuotaItemsText = lowModels.length > 0
        ? lowModels.join(', ')
        : payload.message
          || (platform === 'grok'
            ? t('grok.quotaAlert.unknownItem', '未知配额项')
            : t('quotaAlert.modal.unknownModel', '未知模型'));
      const thresholdText = payload.threshold_display
        || (payload.threshold != null ? `${payload.threshold}%` : '—');
      const lowestText = payload.lowest_percentage != null
        ? `${payload.lowest_percentage}%`
        : '—';

      showModal({
        title: t('quotaAlert.modal.title', '配额预警'),
        description: t(
          'quotaAlert.modal.desc',
          '当前账号配额已达到预警阈值，请尽快处理。'
        ),
        width: 'md',
        content: (
          <div className="quota-alert-modal-content">
            <div className="quota-alert-modal-row">
              <span>{t('quotaAlert.modal.platform', '平台')}</span>
              <strong>{platformLabel}</strong>
            </div>
            <div className="quota-alert-modal-row">
              <span>{t('quotaAlert.modal.account', '当前账号')}</span>
              <strong>{maskedCurrentEmail}</strong>
            </div>
            <div className="quota-alert-modal-row">
              <span>{t('quotaAlert.modal.threshold', '预警阈值')}</span>
              <strong>{thresholdText}</strong>
            </div>
            <div className="quota-alert-modal-row">
              <span>{t('quotaAlert.modal.lowest', '当前最低')}</span>
              <strong>{lowestText}</strong>
            </div>
            <div className="quota-alert-modal-row quota-alert-modal-row--stack">
              <span>
                {platform === 'grok'
                  ? t('grok.quotaAlert.items', '触发配额项')
                  : t('quotaAlert.modal.models', '触发模型')}
              </span>
              <strong>{lowQuotaItemsText}</strong>
            </div>
            <div className="quota-alert-modal-row">
              <span>{t('quotaAlert.modal.recommended', '建议切换')}</span>
              <strong>
                {maskedRecommendedEmail || t('quotaAlert.modal.noRecommendation', '暂无可切换账号')}
              </strong>
            </div>
          </div>
        ),
        actions: [
          {
            id: 'quota-alert-later',
            label: t('quotaAlert.modal.later', '稍后处理'),
            variant: 'secondary',
          },
          {
            id: 'quota-alert-open-settings',
            label: t('quotaAlert.modal.openSettings', '调整预警设置'),
            variant: 'secondary',
            autoClose: false,
            onClick: () => {
              openQuickSettingsForPlatform(platform);
            },
          },
          ...(hasRecommendation
            ? [{
                id: 'quota-alert-switch',
                label: t('quotaAlert.modal.switchNow', '快捷切号到 {{email}}', {
                  email: maskedRecommendedEmail,
                }),
                variant: 'primary' as const,
                autoClose: false,
                onClick: async () => {
                  try {
                    const targetAccountId = payload.recommended_account_id as string;
                    if (platform === 'codex') {
                      await useCodexAccountStore.getState().switchAccount(targetAccountId);
                      setPage('codex');
                    } else if (platform === 'claude') {
                      await useClaudeAccountStore.getState().switchAccount(targetAccountId);
                      setPage('claude');
                    } else if (platform === 'github_copilot') {
                      await useGitHubCopilotAccountStore.getState().switchAccount(targetAccountId);
                      setPage('github-copilot');
                    } else if (platform === 'windsurf') {
                      await useWindsurfAccountStore.getState().switchAccount(targetAccountId);
                      setPage('windsurf');
                    } else if (platform === 'kiro') {
                      await useKiroAccountStore.getState().switchAccount(targetAccountId);
                      setPage('kiro');
                    } else if (platform === 'cursor') {
                      await useCursorAccountStore.getState().switchAccount(targetAccountId);
                      setPage('cursor');
                    } else if (platform === 'grok') {
                      await useGrokAccountStore.getState().switchAccount(targetAccountId);
                      setPage('grok');
                    } else if (platform === 'codebuddy') {
                      await useCodebuddyAccountStore.getState().switchAccount(targetAccountId);
                      setPage('codebuddy');
                    } else if (platform === 'codebuddy_cn') {
                      await useCodebuddyCnAccountStore.getState().switchAccount(targetAccountId);
                      setPage('codebuddy-cn');
                    } else if (platform === 'qoder') {
                      await useQoderAccountStore.getState().switchAccount(targetAccountId);
                      setPage('qoder');
                    } else if (platform === 'qoder_cn') {
                      await useQoderCnAccountStore.getState().switchAccount(targetAccountId);
                      setPage('qoder-cn');
                    } else if (platform === 'trae') {
                      await useTraeAccountStore.getState().switchAccount(targetAccountId);
                      setPage('trae');
                    } else if (platform === 'workbuddy_ai') {
                      await useWorkbuddyAiAccountStore.getState().switchAccount(targetAccountId);
                      setPage('workbuddy_ai');
                    } else if (platform === 'workbuddy') {
                      await useWorkbuddyAccountStore.getState().switchAccount(targetAccountId);
                      setPage('workbuddy');
                    } else if (platform === 'minimaxcode') {
                      await useMinimaxCodeAccountStore.getState().switchAccount(targetAccountId);
                      setPage('minimaxcode');
                    } else if (platform === 'zed') {
                      await useZedAccountStore.getState().switchAccount(targetAccountId);
                      setPage('zed');
                    } else {
                      await useAccountStore.getState().switchAccount(targetAccountId);
                      setPage('overview');
                    }
                    closeModal();
                  } catch (error) {
                    showModal({
                      title: t('quotaAlert.modal.switchFailedTitle', '切号失败'),
                      description: t('quotaAlert.modal.switchFailedBody', '快捷切号失败：{{error}}', {
                        error: String(error),
                      }),
                      width: 'sm',
                      actions: [
                        {
                          id: 'quota-alert-switch-failed-ok',
                          label: t('common.confirm', '确定'),
                          variant: 'primary',
                        },
                      ],
                    });
                  }
                },
              }]
            : []),
        ],
      });
    });
  }, [closeModal, openQuickSettingsForPlatform, showModal, t]);

  useEffect(() => {

    const handleWakeupResult = (payload: WakeupTaskResultPayload) => {
      if (!payload || typeof payload.taskId !== 'string') return;

      window.dispatchEvent(new CustomEvent('wakeup-task-result', { detail: payload }));
    };

    return subscribeTauriEvent<WakeupTaskResultPayload>('wakeup://task-result', (event) => {
      handleWakeupResult(event.payload);
    });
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

  useEffect(() => {

    const refreshTasks = [
      {
        command: 'refresh_current_quota',
        errorMessage: 'Failed to refresh Antigravity IDE quotas:',
      },
      {
        command: 'refresh_current_codex_quota',
        errorMessage: 'Failed to refresh Codex quotas:',
      },
      {
        command: 'refresh_all_claude_quotas',
        errorMessage: 'Failed to refresh Claude quotas:',
      },
      {
        command: 'refresh_all_github_copilot_tokens',
        errorMessage: 'Failed to refresh GitHub Copilot quotas:',
      },
      {
        command: 'refresh_all_windsurf_tokens',
        errorMessage: 'Failed to refresh Devin quotas:',
      },
      {
        command: 'refresh_all_kiro_tokens',
        errorMessage: 'Failed to refresh Kiro quotas:',
      },
      {
        command: 'refresh_all_cursor_tokens',
        errorMessage: 'Failed to refresh Cursor:',
      },
      {
        command: 'refresh_all_grok_accounts',
        errorMessage: 'Failed to refresh Grok:',
      },
      {
        command: 'refresh_all_codebuddy_tokens',
        errorMessage: 'Failed to refresh CodeBuddy:',
      },
      {
        command: 'refresh_all_codebuddy_cn_tokens',
        errorMessage: 'Failed to refresh CodeBuddy CN:',
      },
      {
        command: 'refresh_all_qoder_tokens',
        errorMessage: 'Failed to refresh Qoder:',
      },
      {
        command: 'refresh_all_qoder_cn_tokens',
        errorMessage: 'Failed to refresh Qoder CN:',
      },
      {
        command: 'refresh_all_zcode_accounts',
        errorMessage: 'Failed to refresh ZCode:',
      },
      {
        command: 'refresh_all_t3code_accounts',
        errorMessage: 'Failed to refresh T3 Code:',
      },
      {
        command: 'refresh_all_trae_tokens',
        errorMessage: 'Failed to refresh Trae:',
      },
      {
        command: 'refresh_all_workbuddy_tokens',
        errorMessage: 'Failed to refresh WorkBuddy:',
      },
      {
        command: 'refresh_all_workbuddy_ai_tokens',
        errorMessage: 'Failed to refresh WorkBuddy AI:',
      },
      {
        command: 'refresh_all_minimax_code_tokens',
        errorMessage: 'Failed to refresh MiniMax Code:',
      },
      ...(isPlatformAvailable('gemini_desktop')
        ? [{
            command: 'refresh_all_gemini_desktop_accounts',
            errorMessage: 'Failed to refresh Gemini Desktop:',
          }]
        : []),
      {
        command: 'refresh_all_zed_tokens',
        errorMessage: 'Failed to refresh Zed:',
      },
    ] as const;

    return subscribeTauriEvent('tray:refresh_quota', async () => {
      if (trayRefreshInFlightRef.current) {
        return;
      }
      trayRefreshInFlightRef.current = true;

      try {
        await Promise.all(
          refreshTasks.map(({ command, errorMessage }) =>
            invoke(command, command === 'refresh_current_quota'
              ? { runtimeTarget: getAntigravityRuntimeTarget() }
              : undefined).catch((error) => {
              console.error(errorMessage, error);
            }),
          ),
        );
      } finally {
        trayRefreshInFlightRef.current = false;
      }
    });
  }, []);

  useEffect(() => {
    const handlePayload = (payload: unknown) => {
      if (!payload || typeof payload !== 'object') return;
      const detail = payload as AppPathMissingDetail;
      if (detail.app === 'codex') {
        const retry = detail.retry;
        if (!retry || retry.kind === 'instance' || retry.kind === 'default'
          || retry.kind === 'switchAccount' || retry.kind === 'codexCommand') {
          recoverLegacyCodexPath(retry);
        }
        return;
      }
      if (!isLaunchPathApp(detail.app) && !isCliPathApp(detail.app)) return;
      const queue = appPathRequests.current;
      if (!detail.resume && queue.some((current) => current.app === detail.app
        && JSON.stringify(current.retry) === JSON.stringify(detail.retry))) return;
      queue.push(detail);
      if (queue.length === 1) setAppPathMissing(detail);
    };

    const unlisten = subscribeTauriEvent('app:path_missing', (event) => {
      handlePayload(event.payload);
    });

    const handleWindowEvent = (event: Event) => {
      const custom = event as CustomEvent<AppPathMissingDetail>;
      if (isCliPathApp(custom.detail?.app) && custom.detail.resume) custom.preventDefault();
      handlePayload(custom.detail);
    };
    window.addEventListener('app-path-missing', handleWindowEvent as EventListener);

    return () => {
      unlisten();
      window.removeEventListener('app-path-missing', handleWindowEvent as EventListener);
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (!appPathMissing) {
      setAppPathDraft('');
      setAppLaunchCandidates([]);
      setAppPathDetecting(false);
      setAppPathActionError('');
      setAppPathScanError('');
      return () => {
        active = false;
      };
    }
    setAppPathDraft('');
    setAppPathActionError('');
    setAppPathScanError('');
    setAppLaunchCandidates([]);
    (async () => {
      try {
        const app = appPathMissing.app;
        const currentPath = isCliPathApp(app)
          ? await readCliLaunchPath(app)
          : await invoke<GeneralConfig>('get_general_config').then((config) =>
            isTraePlatformApp(app) ? getTraeAppPath(config, app) : config[app === 'antigravity'
              ? antigravityRecoveryApp === 'antigravity_legacy' ? 'antigravity_legacy_app_path' : 'antigravity_app_path'
              : app === 'minimaxcode' ? 'minimax_code_app_path' : `${app}_app_path` as const]);
        if (active) {
          const normalizedPath = currentPath || '';
          const shouldClearClaudeDefaultTarget =
            appPathMissing.app === 'claude' &&
            appPathMissing.retry?.kind === 'instance' &&
            isClaudeWindowsAppLaunchTarget(normalizedPath);
          setAppPathDraft(shouldClearClaudeDefaultTarget ? '' : normalizedPath);
        }
      } catch (error) {
        console.error('Failed to load app path config:', error);
      }
    })();
    return () => {
      active = false;
    };
  }, [appPathMissing, antigravityRecoveryApp]);

  const handlePickMissingAppPath = async () => {
    if (appPathSetting) return;
    try {
      const selected = await open({
        multiple: false,
        directory: false,
      });
      const path = Array.isArray(selected) ? selected[0] : selected;
      if (path) {
        setAppPathActionError('');
        setAppPathScanError('');
        setAppPathDraft(path);
        setAppLaunchCandidates([]);
      }
    } catch (error) {
      console.error('选择应用路径失败:', error);
    }
  };

  const closeMissingAppPath = () => {
    appPathMissing?.cancel?.();
    advanceAppPathRequest();
  };

  const handleSaveMissingAppPath = async () => {
    if (!appPathMissing || appPathSetting || appPathDetecting) return;
    const path = appPathDraft.trim();
    if (!path && appPathMissing.retry?.kind !== 'configure') return;
    setAppPathScanError('');
    if (
      appPathMissing.app === 'claude' &&
      appPathMissing.retry?.kind === 'instance' &&
      isClaudeWindowsAppLaunchTarget(path)
    ) {
      setAppPathActionError(
        t(
          'appPath.missing.claudeMultiInstanceRequiresExe',
          'Claude 应用多开需要真实 Claude.exe 路径；Microsoft Store 启动目标仅适用于默认桌面端。',
        ),
      );
      return;
    }
    setAppPathSetting(true);
    setAppPathActionError('');
    setAppPathScanError('');
    try {
      const app = appPathMissing.app;
      const retry = appPathMissing.retry;
      const notifySavedPath = async () => {
        if (!appPathMissing.acpRuntime) {
          window.dispatchEvent(new Event('config-updated'));
          return;
        }
        const ready = await checkAcpRuntime(appPathMissing.acpRuntime, true)
          .catch(() => { throw new Error(t('appPath.missing.checkFailed')); });
        if (!ready) throw new Error(t(`acpRuntime.${appPathMissing.acpRuntime}`));
        window.dispatchEvent(new CustomEvent('config-updated', { detail: { launchPathTarget: app } }));
      };
      const antigravityInstanceStartCommand =
        antigravityRecoveryTarget === 'antigravity'
          ? 'antigravity_legacy_start_instance'
          : 'start_instance';
      if (isCliPathApp(app)) {
        await saveCliLaunchPath(app, path);
        await appPathMissing.resume?.();
        await notifySavedPath();
        advanceAppPathRequest();
        return;
      }
      await invoke('set_app_path', { app: app === 'antigravity' ? antigravityRecoveryApp : app, path, validate: true });
      await notifySavedPath();
      if (retry?.kind === 'configure') {
        advanceAppPathRequest();
        return;
      }
      if (retry?.kind === 'switchAccount' && retry.accountId) {
        const store = app === 'workbuddy' ? useWorkbuddyAccountStore
          : app === 'workbuddy_ai' ? useWorkbuddyAiAccountStore
          : app === 'minimaxcode' ? useMinimaxCodeAccountStore
          : app === 'zcode' ? useZcodeAccountStore
          : app === 't3code' ? useT3codeAccountStore
          : app === 'qoder' ? useQoderAccountStore
          : app === 'claude' ? useClaudeAccountStore
          : app === 'zed' ? useZedAccountStore : undefined;
        if (store) {
          await store.getState().switchAccount(retry.accountId);
        } else if (app === 'antigravity') {
          await invoke('switch_account', {
            accountId: retry.accountId,
            runtimeTarget: retry.runtimeTarget,
            launch: retry.launch,
          });
          await Promise.allSettled([
            useAccountStore.getState().fetchAccounts(),
            useAccountStore.getState().fetchCurrentAccount(antigravityRecoveryTarget),
          ]);
        }
      } else {
        const instanceId = retry?.kind === 'instance' || retry?.kind === 'launchOnly'
          ? retry.instanceId ?? '__default__' : '__default__';
        const command = LAUNCH_ONLY_COMMANDS[app];
        const instanceCommand = INSTANCE_START_COMMANDS[app];
        if (command && (retry?.kind === 'launchOnly' || !instanceCommand)) {
          await invoke(command);
        } else if (isTraePlatformApp(app)) {
          await invoke(retry?.kind === 'launchOnly' ? 'trae_launch_current' : 'trae_start_instance', {
            platformId: app, instanceId,
          });
        } else if (instanceCommand) {
          await invoke(instanceCommand, { instanceId });
        } else if (app === 'antigravity') {
          if (retry?.kind === 'launchOnly') {
            await invoke('antigravity_launch_current', { runtimeTarget: antigravityRecoveryTarget });
          } else {
            await invoke(antigravityInstanceStartCommand, { instanceId });
          }
        }
      }
      advanceAppPathRequest();
      setAppPathSetting(false);
    } catch (error) {
      if (isCodexInstanceAccountConflict(error)) {
        advanceAppPathRequest();
        setAppPathSetting(false);
        return;
      }
      console.error('设置应用路径失败:', error);
      setAppPathActionError((readMissingLaunchPathApp(error) || /^CLI_PATH_NOT_FOUND:/.test(String(error).replace(/^Error: /, '')))
        ? t('appPath.missing.invalidPath', { app: appPathMissingAppName })
        : appPathMissing.app === 'qoder' || appPathMissing.app === 'qoder_cn'
          ? formatQoderError(error, appPathMissing.app === 'qoder_cn' ? 'cn' : 'global')
          : String(error));
      setAppPathSetting(false);
    } finally {
      setAppPathSetting(false);
    }
  };

  const handleResetMissingAppPath = async () => {
    if (!appPathMissing || appPathSetting || appPathDetecting) return;
    const scanApp = appPathMissing.app === 'antigravity' ? antigravityRecoveryApp : appPathMissing.app;

    if (isWindowsPlatform() && !isCliPathApp(scanApp)) {
      setAppPathDetecting(true);
      setAppPathActionError('');
      setAppPathScanError('');
      try {
        const candidates = await invoke<AppLaunchCandidate[]>('scan_app_launch_targets', {
          app: scanApp,
        });
        setAppLaunchCandidates(candidates);
        if (appPathMissing.app === 'claude' && appPathMissing.retry?.kind === 'instance') {
          const hasMultiInstanceCandidate = candidates.some(
            (candidate) => candidate.supports_multi_instance,
          );
          if (!hasMultiInstanceCandidate && candidates.length > 0) {
            setAppPathScanError(
              t(
                'appPath.missing.claudeMultiInstanceRequiresExe',
                'Claude 应用多开需要真实 Claude.exe 路径；Microsoft Store 启动目标仅适用于默认桌面端。',
              ),
            );
          }
        }
        if (candidates.length === 0) {
          const detected = await invoke<string | null>('detect_app_path', { app: scanApp, force: true });
          if (detected) {
            setAppPathDraft(detected.trim());
            return;
          }
          setAppPathScanError(
            t('appPath.missing.scanEmptyGeneric', { app: appPathMissingAppName }),
          );
        }
      } catch (error) {
        console.error('Scanning client launch targets failed:', error);
        setAppPathScanError(displayError(error));
      } finally {
        setAppPathDetecting(false);
      }
      return;
    }
    setAppPathDetecting(true);
    try {
      const detected = isCliPathApp(scanApp) ? await readCliLaunchPath(scanApp, true)
        : await invoke<string | null>('detect_app_path', { app: scanApp, force: true });
      setAppPathActionError('');
      setAppPathScanError('');
      if (detected) setAppPathDraft(detected.trim());
      else setAppPathScanError(t('appPath.missing.scanEmptyGeneric', { app: appPathMissingAppName }));
    } catch (error) {
      console.error('自动探测应用路径失败:', error);
    } finally {
      setAppPathDetecting(false);
    }
  };

  const handleSelectAppLaunchCandidate = (candidate: AppLaunchCandidate) => {
    if (
      appPathMissing?.app === 'claude' &&
      appPathMissing.retry?.kind === 'instance' &&
      !candidate.supports_multi_instance
    ) {
      return;
    }
    setAppPathActionError('');
    setAppPathScanError('');
    setAppPathDraft(candidate.target);
  };

  // 监听窗口关闭请求事件
  useEffect(() => {
    return subscribeTauriEvent<boolean>('window:close_requested', ({ payload }) => {
      setCloseDialogTrayVisible(payload);
    });
  }, []);

  useEffect(() => subscribeTauriEvent<string>('accounts:refresh', ({ payload }) => {
    if (isAntigravityDeletionRefresh(payload)) {
      void refreshAfterAntigravityDeletion().then(() =>
        emitAccountsChanged({ platformId: 'antigravity', reason: 'delete' }),
      );
    }
  }), []);

  useEffect(() => subscribeTauriEvent('cursor:index-recovered', () => {
    void useCursorAccountStore.getState().fetchAccounts();
  }), []);
  useEffect(() => subscribeTauriEvent<AccountSyncEventPayload>(ACCOUNTS_CHANGED_EVENT, ({ payload }) => {
    if (payload?.platformId === 'gemini_desktop' && isPageAvailable('gemini-desktop') && payload.sourceWindowLabel !== getCurrentWindow().label) {
      void useGeminiAccountStore.getState().fetchAccounts(true);
    }
    if (payload?.platformId === 'antigravity' && payload.reason === 'wakeup-quota-refresh') {
      void useAccountStore.getState().fetchAccounts({ background: true });
    }
    if (payload?.platformId === 'codex' && payload.reason === 'model-catalog-refresh') {
      void useCodexAccountStore.getState().fetchAccounts();
    }
  }), []);

  useEffect(() => subscribeTauriEvent<AccountSyncEventPayload>(CURRENT_ACCOUNT_CHANGED_EVENT, ({ payload }) => {
    if (payload?.platformId === 'gemini_desktop' && isPageAvailable('gemini-desktop') && payload.sourceWindowLabel !== getCurrentWindow().label) {
      void useGeminiAccountStore.getState().fetchCurrentAccountId();
    }
  }), []);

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

  useEffect(() => {
    const handleRequestNavigate = (e: Event) => {
      const custom = e as CustomEvent<Page>;
      if (custom.detail) {
        setPage(custom.detail);
      }
    };
    window.addEventListener('app-request-navigate', handleRequestNavigate as EventListener);
    return () => {
      window.removeEventListener('app-request-navigate', handleRequestNavigate as EventListener);
    };
  }, []);

  useEffect(() => {
    const handleOpenPlatformLayout = (e: Event) => {
      const custom = e as CustomEvent<{ groupId?: string | null }>;
      const groupId =
        custom.detail && typeof custom.detail.groupId === 'string' && custom.detail.groupId.trim()
          ? custom.detail.groupId.trim()
          : null;
      setPlatformLayoutRequestedGroupId(groupId);
      setShowPlatformLayoutModal(true);
    };

    window.addEventListener('app-open-platform-layout', handleOpenPlatformLayout as EventListener);
    return () => {
      window.removeEventListener('app-open-platform-layout', handleOpenPlatformLayout as EventListener);
    };
  }, []);
  const suspenseFallback = (
    <div className="loading-state">
      {t('common.loading', '加载中...')}
    </div>
  );

  const appPathMissingAppName = appPathMissing
    ? appPathMissing.app === 'antigravity' && antigravityRecoveryApp === 'antigravity'
      ? 'Antigravity IDE'
      : isCliPathApp(appPathMissing.app) ? CLI_PATH_LABELS[appPathMissing.app] : APP_PATH_LABELS[appPathMissing.app]
    : '';
  const appPathMissingPathLabel = t('appPath.missing.pathLabel', { app: appPathMissingAppName });
  const appPathMissingBusy = appPathSetting || appPathDetecting;
  const claudeWindowsTarget = isWindowsPlatform() && appPathMissing?.app === 'claude';
  const claudeMultiInstanceNeedsExe = claudeWindowsTarget && appPathMissing?.retry?.kind === 'instance';
  const shouldRenderUpdateNotification = showUpdateNotification
    || (updateRemindersEnabled && updateAction.state !== 'hidden');
  const activeEnvironmentId = useRemoteEnvironmentStore((state) => state.activeEnvironmentId);
  const fetchRemoteEnvironments = useRemoteEnvironmentStore((state) => state.fetchEnvironments);

  useEffect(() => {
    void fetchRemoteEnvironments();
  }, [fetchRemoteEnvironments]);

  useEffect(() => {
    if (
      activeEnvironmentId !== LOCAL_ENVIRONMENT_ID &&
      !isPageSupportedInRemoteEnvironment(page)
    ) {
      setPage('codex');
    }
  }, [activeEnvironmentId, page, setPage]);

  return (
    <div
      dir={i18n.dir()}
      className="ss-app-root"
    >
      <AppBackground />
      <ClientInitializationStatus />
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
      <GlobalModal />
      <CodexSwitchProgressModal />
      <CodexCliDaemonNotice />
      <WindowsOperationDialog />
      <AntigravityRecoveryDialog />

      {/* 关闭确认对话框 */}
      {closeDialogTrayVisible !== null && (
        <Suspense fallback={null}>
          <CloseConfirmDialog trayVisible={closeDialogTrayVisible} onClose={() => setCloseDialogTrayVisible(null)} />
        </Suspense>
      )}

      {appPathMissing && (
        <MissingAppPathDialog
          appPathMissing={appPathMissing}
          appPathMissingAppName={appPathMissingAppName}
          appPathMissingPathLabel={appPathMissingPathLabel}
          appPathMissingBusy={appPathMissingBusy}
          appPathSetting={appPathSetting}
          appPathDetecting={appPathDetecting}
          appPathDraft={appPathDraft}
          appLaunchCandidates={appLaunchCandidates}
          appPathActionError={appPathActionError}
          appPathScanError={appPathScanError}
          claudeWindowsTarget={claudeWindowsTarget}
          claudeMultiInstanceNeedsExe={claudeMultiInstanceNeedsExe}
          isCurrentRequest={(detail) => appPathRequests.current[0] === detail}
          onAdvanceRequest={advanceAppPathRequest}
          onClose={closeMissingAppPath}
          onDraftChange={(value) => {
            setAppPathActionError('');
            setAppPathScanError('');
            setAppLaunchCandidates([]);
            setAppPathDraft(value);
          }}
          onPickPath={handlePickMissingAppPath}
          onResetPath={handleResetMissingAppPath}
          onSavePath={handleSaveMissingAppPath}
          onSelectCandidate={handleSelectAppLaunchCandidate}
        />
      )}
      
      <Suspense fallback={null}>
        {showPlatformLayoutModal && (
          <PlatformLayoutModal
            open={showPlatformLayoutModal}
            requestedEditGroupId={platformLayoutRequestedGroupId}
            onClose={() => {
              setShowPlatformLayoutModal(false);
              setPlatformLayoutRequestedGroupId(null);
            }}
          />
        )}
        {logViewerMode !== 'closed' && (
          <LogViewerModal mode={logViewerMode} onModeChange={setLogViewerMode} />
        )}
      </Suspense>
      <SongsongShell
        page={page}
        setPage={setPage}
        onOpenLogViewer={() => setLogViewerMode('expanded')}
        updateAction={updateAction}
        updateRemindersEnabled={updateRemindersEnabled}
        onOpenUpdateModal={handleQuickUpdateActionClick}
      >
        {/* overview 现在是合并后的账号总览页面 */}
        <Suspense fallback={suspenseFallback}>
          <VisibleBootPage when={page === 'dashboard'}>
            <SongsongHomePage
              onNavigate={setPage}
            />
          </VisibleBootPage>
          <VisibleBootPage when={
            page === 'overview' ||
            page === 'gemini-desktop' ||
            page === 'codex' ||
            page === 'claude' ||
            page === 'claude-cli' ||
            page === 'github-copilot' ||
            page === 'windsurf' ||
            page === 'kiro' ||
            page === 'cursor' ||
            page === 'grok' ||
            page === 'codebuddy' ||
            page === 'codebuddy-cn' ||
            page === 'qoder' ||
            page === 'qoder-cn' ||
            page === 'zcode' ||
            page === 't3code' ||
            page === 'orca' ||
            page === 'trae' ||
            page === 'trae-solo' ||
            page === 'trae-cn' ||
            page === 'trae-solo-cn' ||
            page === 'workbuddy_ai' ||
            page === 'workbuddy' ||
            page === 'minimaxcode' ||
            page === 'zed'
          }>
            <SongsongAccountVaultPage
              platformId={
                page === 'overview'
                  ? selectedAgent === 'antigravity' || selectedAgent === 'antigravity_ide'
                    ? selectedAgent
                    : 'all'
                  : (resolvePlatformIdFromPage(page) as PlatformId | null) ??
                    (selectedAgent !== 'all' ? selectedAgent : 'all')
              }
              onNavigate={setPage}
            />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'privacy-shield'} motion>
            <PrivacyShieldPage />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'extensions-hub'} motion>
            <ExtensionsHubPage />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'data-manager'} motion>
            <DataManagerPage />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'usage-forecast'} motion>
            <AgentProfileInsightsPage onNavigate={setPage} />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'mcp-manager'} motion>
            <ExtensionsHubPage initialKind="mcp" />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'skills-manager'} motion>
            <ExtensionsHubPage initialKind="skills" />
          </VisibleBootPage>
          <VisibleBootPage when={page === 'settings'}>
            <SongsongSettingsPage
              onOpenLogViewer={() => setLogViewerMode('expanded')}
              updateAction={updateAction}
              onOpenUpdateModal={handleQuickUpdateActionClick}
            />
          </VisibleBootPage>
        </Suspense>
      </SongsongShell>
    </div>
  );
}

function App() {
  return <>
    <MainApp />
    <CodexPathRecoveryDialog />
  </>;
}

export default App;
