import { useTranslation } from 'react-i18next';
import { FolderOpen, Gauge, Terminal, Wallet } from 'lucide-react';
import type { GeneralConfig } from '../quickSettingsPlatform';
import { QuickSwitchRow } from '../QuickSwitchRow';
import { CodexSshSyncSettingsControl } from './CodexSshSyncSettingsControl';
import { CodexContextManagementControl } from './CodexContextManagementControl';
import { CodexModelCatalogSettings } from './CodexModelCatalogSettings';

type Props = {
  config: GeneralConfig;
  saveConfig: (patch: Partial<GeneralConfig>) => void;
  isWindows: boolean;
  active: boolean;
  catalogRevision: number;
  remoteCodexOAuthAppVersion?: string | null;
};

// 维护操作完成后按原版本号刷新模型目录，通用保存和错误提示仍由弹窗统一管理。
export function CodexQuickGeneralSettings({
  config, saveConfig, isWindows, active, catalogRevision, remoteCodexOAuthAppVersion,
}: Props) {
  const { t } = useTranslation();
  return (
    <div className="qs-section" data-dialog-section={t('settings.tabs.general')}>
      <QuickSwitchRow
        checked={config.codex_local_access_entry_visible}
        onChange={(e) =>
          saveConfig({ codex_local_access_entry_visible: e.target.checked })
        }
      >
        <FolderOpen size={15} />
        <span>
          {t(
            'settings.general.codexLocalAccessEntryVisible',
            '显示 API 服务入口',
          )}
        </span>
      </QuickSwitchRow>
      <div className="qs-hint">
        {t(
          'settings.general.codexLocalAccessEntryVisibleDesc',
          '仅控制 Codex 总览中的 API 服务入口显示，不会停止本地 API 服务；关闭后可在这里重新打开。',
        )}
      </div>
      <QuickSwitchRow
        style={{ marginTop: 8 }}
        checked={Boolean(config.codex_app_ui_injection_enabled)}
        onChange={(event) =>
          saveConfig({
            codex_app_ui_injection_enabled: event.target.checked,
          })
        }
      >
        <Gauge size={15} />
        <span>
          {t('settings.general.codexAppUiInjection')}
        </span>
      </QuickSwitchRow>
      <div className="qs-hint">
        {t('settings.general.codexAppUiInjectionDesc')}
      </div>
      <div className="qs-row" style={{ marginTop: 8 }}>
        <div className="qs-row-label">
          <span>{t('settings.general.codexOAuthAppVersion', 'OAuth 客户端版本')}</span>
        </div>
        <div className="qs-row-control">
          <input
            type="text"
            className="qs-path-input"
            value={config.codex_oauth_app_version || ''}
            placeholder={t('settings.general.codexOAuthAppVersionPlaceholder', {
              defaultValue: '留空使用 {{version}}',
              version: remoteCodexOAuthAppVersion || '26.820.60940',
            })}
            onChange={(event) =>
              saveConfig({ codex_oauth_app_version: event.target.value })
            }
          />
        </div>
      </div>
      <div className="qs-hint">
        {t('settings.general.codexOAuthAppVersionDesc', {
          defaultValue: '留空跟随远端默认值 {{version}}；填写后仅覆盖 OAuth 授权链接中的版本字段。',
          version: remoteCodexOAuthAppVersion || '26.820.60940',
        })}
      </div>
      <CodexModelCatalogSettings key={catalogRevision} />
      {isWindows && (
        <>
          <QuickSwitchRow
            style={{ marginTop: 8 }}
            checked={config.codex_sync_wsl}
            onChange={(e) =>
              saveConfig({ codex_sync_wsl: e.target.checked })
            }
          >
            <Terminal size={15} />
            <span>{t('settings.general.codexSyncWsl', '同步 Codex 到 WSL')}</span>
          </QuickSwitchRow>
          <div className="qs-hint">
            {t(
              'settings.general.codexSyncWslDesc',
              '切换默认 Codex 账号后，同时写入 WSL 的 Codex 配置目录。',
            )}
          </div>
          {config.codex_sync_wsl && (
            <div className="qs-path-control" style={{ marginTop: 8 }}>
              <input
                type="text"
                className="qs-path-input"
                value={config.codex_wsl_config_dir}
                placeholder={t(
                  'settings.general.codexWslConfigDirPlaceholder',
                  '\\\\wsl.localhost\\Ubuntu-24.04\\home\\user\\.codex',
                )}
                onChange={(e) =>
                  saveConfig({ codex_wsl_config_dir: e.target.value })
                }
              />
            </div>
          )}
        </>
      )}
      <CodexSshSyncSettingsControl variant="quick" />
      <CodexContextManagementControl variant="quick" active={active} />
      <QuickSwitchRow
        style={{ marginTop: 8 }}
        checked={!config.codex_hide_relay_quota}
        onChange={(e) =>
          saveConfig({
            codex_hide_relay_quota: !e.target.checked,
          })
        }
      >
        <Wallet size={15} />
        <span>
          {t(
            'settings.general.codexHideRelayQuota',
            '余额开关',
          )}
        </span>
      </QuickSwitchRow>
      <div className="qs-hint">
        {t(
          'settings.general.codexHideRelayQuotaDesc',
          '关闭后，隐藏 Codex 中转站余额，并停止自动和手动余额查询。',
        )}
      </div>
    </div>
  );
}
