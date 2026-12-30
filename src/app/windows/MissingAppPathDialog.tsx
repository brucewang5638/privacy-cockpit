import { FolderOpen, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { DialogFrame } from '../../components/DialogFrame';
import { AcpRuntimeHelp } from '../../components/codex/AcpRuntimeHelp';
import { isCliPathApp } from '../../utils/cliLaunchPath';
import {
  isTraePlatformApp,
  isWindowsPlatform,
  type AppLaunchCandidate,
  type AppPathMissingDetail,
} from '../navigation/pageRouting';

interface MissingAppPathDialogProps {
  appPathMissing: AppPathMissingDetail;
  appPathMissingAppName: string;
  appPathMissingPathLabel: string;
  appPathMissingBusy: boolean;
  appPathSetting: boolean;
  appPathDetecting: boolean;
  appPathDraft: string;
  appLaunchCandidates: AppLaunchCandidate[];
  appPathActionError: string;
  appPathScanError: string;
  claudeWindowsTarget: boolean;
  claudeMultiInstanceNeedsExe: boolean;
  isCurrentRequest: (detail: AppPathMissingDetail) => boolean;
  onAdvanceRequest: () => void;
  onClose: () => void;
  onDraftChange: (value: string) => void;
  onPickPath: () => void;
  onResetPath: () => void;
  onSavePath: () => void;
  onSelectCandidate: (candidate: AppLaunchCandidate) => void;
}

export function MissingAppPathDialog({
  appPathMissing,
  appPathMissingAppName,
  appPathMissingPathLabel,
  appPathMissingBusy,
  appPathSetting,
  appPathDetecting,
  appPathDraft,
  appLaunchCandidates,
  appPathActionError,
  appPathScanError,
  claudeWindowsTarget,
  claudeMultiInstanceNeedsExe,
  isCurrentRequest,
  onAdvanceRequest,
  onClose,
  onDraftChange,
  onPickPath,
  onResetPath,
  onSavePath,
  onSelectCandidate,
}: MissingAppPathDialogProps) {
  const { t } = useTranslation();

  return (
    <div className="modal-overlay" style={{ zIndex: 10100 }}>
      <DialogFrame
        className="modal app-path-missing-modal"
        title={appPathMissing.retry?.kind === 'configure' ? appPathMissingPathLabel : t('appPath.missing.title')}
        onClose={onClose}
        closeDisabled={appPathMissingBusy}
      >
        <div className="modal-body qs-body">
          <div className="qs-section">
            {appPathMissing.acpRuntime && (
              <AcpRuntimeHelp
                key={appPathMissing.acpRuntime}
                platform={appPathMissing.acpRuntime}
                reported
                inPathDialog
                onReady={() => {
                  if (!appPathSetting && isCurrentRequest(appPathMissing)) onAdvanceRequest();
                }}
              />
            )}
            <p className="app-path-missing-desc">
              {appPathMissing.invalidWorkbuddyPath
                ? t('workbuddy.errors.nodeAppPath', { path: appPathMissing.invalidWorkbuddyPath })
                : appPathMissing.retry?.kind === 'configure'
                  ? t('appPath.missing.configureHint')
                  : isCliPathApp(appPathMissing.app)
                    ? t('appPath.missing.cliHint', { app: appPathMissingAppName })
                    : t('appPath.missing.desc', { app: appPathMissingAppName })}
            </p>
            {appPathMissing.retry?.kind === 'launchOnly' && (
              <p className="app-path-missing-hint">{t('appPath.missing.accountAlreadySwitched')}</p>
            )}
            {claudeMultiInstanceNeedsExe ? (
              <p className="app-path-missing-hint">
                {t(
                  'appPath.missing.claudeMultiInstanceRequiresExe',
                  'Claude 应用多开需要真实 Claude.exe 路径；Microsoft Store 启动目标仅适用于默认桌面端。',
                )}
              </p>
            ) : null}
          </div>

          <div className="qs-section">
            <div className="qs-section-header">
              <FolderOpen size={15} />
              <span>{appPathMissingPathLabel}</span>
            </div>
            <div className="qs-path-control">
              <input
                type="text"
                className="dt-input qs-path-input"
                aria-label={appPathMissingPathLabel}
                autoFocus
                value={appPathDraft}
                placeholder={
                  claudeWindowsTarget
                    ? t(
                        'appPath.missing.claudeTargetPlaceholder',
                        'Claude.exe 路径或 shell:AppsFolder\\...',
                      )
                    : t('settings.general.codexAppPathPlaceholder', '默认路径')
                }
                onChange={(e) => onDraftChange(e.target.value)}
                disabled={appPathMissingBusy}
              />
              <div className="qs-path-actions">
                <button
                  className="dt-btn"
                  onClick={onPickPath}
                  disabled={appPathMissingBusy}
                >
                  {t('settings.general.codexPathSelect', '选择')}
                </button>
                <button
                  className="dt-btn"
                  onClick={onResetPath}
                  disabled={appPathMissingBusy}
                  title={
                    appPathDetecting
                      ? t('common.loading', '加载中...')
                      : isWindowsPlatform()
                        ? t('appPath.missing.scanApps', '检测运行中应用')
                        : appPathMissing.app === 'vscode'
                          ? t('settings.general.vscodePathReset', '重置默认')
                          : appPathMissing.app === 'windsurf'
                            ? t('settings.general.windsurfPathReset', '重置默认')
                            : appPathMissing.app === 'kiro'
                              ? t('settings.general.kiroPathReset', '重置默认')
                              : appPathMissing.app === 'cursor'
                                ? t('settings.general.cursorPathReset', '重置默认')
                                : appPathMissing.app === 'codebuddy'
                                  ? t('settings.general.codebuddyPathReset', '重置默认')
                                  : appPathMissing.app === 'codebuddy_cn'
                                    ? t('settings.general.codebuddyPathReset', '重置默认')
                                    : appPathMissing.app === 'qoder'
                                      ? t('settings.general.qoderPathReset', '重置默认')
                                      : appPathMissing.app === 'qoder_cn'
                                        ? t('settings.general.qoderCnPathReset', '重置默认')
                                        : isTraePlatformApp(appPathMissing.app)
                                          ? t('settings.general.traePathReset', '重置默认')
                                          : t('settings.general.codexPathReset', '重置默认')
                  }
                >
                  {isWindowsPlatform() ? (
                    appPathDetecting
                      ? t('common.loading', '加载中...')
                      : t('appPath.missing.scanApps', '检测运行中应用')
                  ) : (
                    <RefreshCw size={12} className={appPathDetecting ? 'spin' : undefined} />
                  )}
                </button>
              </div>
            </div>
            {isWindowsPlatform() && appLaunchCandidates.length > 0 ? (
              <div className="app-path-candidate-list">
                {appLaunchCandidates.map((candidate) => (
                  <button
                    key={`${candidate.target_type}:${candidate.target}`}
                    type="button"
                    className={`app-path-candidate-item${
                      appPathDraft.trim() === candidate.target ? ' selected' : ''
                    }`}
                    onClick={() => onSelectCandidate(candidate)}
                    disabled={
                      appPathMissingBusy ||
                      (claudeMultiInstanceNeedsExe && !candidate.supports_multi_instance)
                    }
                  >
                    <div className="app-path-candidate-main">
                      <span>{candidate.label || appPathMissingAppName}</span>
                      <span className="app-path-candidate-badge">
                        {candidate.target_type === 'windows_app'
                          ? t('appPath.missing.windowsApp', 'Microsoft Store')
                          : 'EXE'}
                      </span>
                    </div>
                    <div className="app-path-candidate-target">{candidate.target}</div>
                    {!candidate.supports_multi_instance ? (
                      <div className="app-path-candidate-note">
                        {t(
                          'appPath.missing.defaultOnly',
                          '仅适用于默认桌面端；应用多开请选择真实 Claude.exe',
                        )}
                      </div>
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}
            {appPathScanError || appPathActionError ? (
              <p className="app-path-missing-error">
                {appPathScanError || appPathActionError}
              </p>
            ) : null}
          </div>
        </div>

        <div className="modal-footer">
          <button
            className="dt-btn"
            onClick={onClose}
            disabled={appPathMissingBusy}
          >
            {t('common.cancel', '取消')}
          </button>
          <button
            className="dt-btn-primary"
            onClick={onSavePath}
            disabled={appPathMissingBusy || (!appPathDraft.trim() && appPathMissing.retry?.kind !== 'configure')}
          >
            {t(appPathMissing.retry?.kind === 'configure' ? 'common.save' : 'appPath.missing.saveAndRetry')}
          </button>
        </div>
      </DialogFrame>
    </div>
  );
}
