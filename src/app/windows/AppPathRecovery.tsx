import { displayError } from '../../utils/displayError';
import { CLI_PATH_LABELS, isCliPathApp, readCliLaunchPath, saveCliLaunchPath } from '../../utils/cliLaunchPath';
import { checkAcpRuntime } from '../../components/codex/AcpRuntimeHelp';
import {
  APP_PATH_LABELS,
  INSTANCE_START_COMMANDS,
  LAUNCH_ONLY_COMMANDS,
  isLaunchPathApp,
  readMissingLaunchPathApp,
} from '../../utils/appLaunchPath';
import { useWorkbuddyAiAccountStore } from '../../stores/accounts/useWorkbuddyAiAccountStore';
import { useZcodeAccountStore } from '../../stores/accounts/useZcodeAccountStore';
import { useT3codeAccountStore } from '../../stores/accounts/useT3codeAccountStore';
import { recoverLegacyCodexPath } from '../../utils/codexPathRecoveryEvents';
import { subscribeTauriEvent } from '../../utils/tauriEventListener';
import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { useTranslation } from 'react-i18next';
import { useAccountStore } from '../../stores/accounts/useAccountStore';
import { useClaudeAccountStore } from '../../stores/accounts/useClaudeAccountStore';
import { formatQoderError } from '../../utils/qoderErrors';
import { useQoderAccountStore } from '../../stores/accounts/useQoderAccountStore';
import { useWorkbuddyAccountStore } from '../../stores/accounts/useWorkbuddyAccountStore';
import { useMinimaxCodeAccountStore } from '../../stores/accounts/useMinimaxCodeAccountStore';
import { useZedAccountStore } from '../../stores/accounts/useZedAccountStore';
import { antigravityAppPathTarget, normalizeAntigravityRuntimeTarget } from '../../utils/antigravityRuntimeTarget';
import { isCodexInstanceAccountConflict } from '../../utils/codexInstanceLaunchConflict';
import { MissingAppPathDialog } from '../../app/windows/MissingAppPathDialog';
import {
  getTraeAppPath,
  isClaudeWindowsAppLaunchTarget,
  isTraePlatformApp,
  isWindowsPlatform,
  type AppLaunchCandidate,
  type AppPathMissingDetail,
  type GeneralConfig,
} from '../navigation/pageRouting';

// 排队处理启动路径修复请求，关闭一条后才展示下一条。
export function AppPathRecovery() {
  const { t } = useTranslation();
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

  const appPathMissingAppName = appPathMissing
    ? appPathMissing.app === 'antigravity' && antigravityRecoveryApp === 'antigravity'
      ? 'Antigravity IDE'
      : isCliPathApp(appPathMissing.app) ? CLI_PATH_LABELS[appPathMissing.app] : APP_PATH_LABELS[appPathMissing.app]
    : '';
  const appPathMissingPathLabel = t('appPath.missing.pathLabel', { app: appPathMissingAppName });
  const appPathMissingBusy = appPathSetting || appPathDetecting;
  const claudeWindowsTarget = isWindowsPlatform() && appPathMissing?.app === 'claude';
  const claudeMultiInstanceNeedsExe = claudeWindowsTarget && appPathMissing?.retry?.kind === 'instance';

  if (!appPathMissing) return null;
  return (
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
  );
}
