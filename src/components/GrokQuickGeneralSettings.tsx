import { useTranslation } from 'react-i18next';
import type { GeneralConfig } from './quickSettingsPlatform';
import { QuickSwitchRow } from './QuickSwitchRow';

type Props = {
  config: GeneralConfig;
  saveConfig: (patch: Partial<GeneralConfig>) => void;
};

export function GrokQuickGeneralSettings({ config, saveConfig }: Props) {
  const { t } = useTranslation();
  return (
    <div className="qs-section">
      <QuickSwitchRow
        checked={config.grok_sync_official_auth_on_switch}
        onChange={(event) =>
          saveConfig({
            grok_sync_official_auth_on_switch: event.target.checked,
          })
        }
      >
        <span>
          {t(
            'quickSettings.grok.syncOfficialAuthOnSwitch',
            '切号同步官方登录',
          )}
        </span>
      </QuickSwitchRow>
      <div className="qs-hint">
        {t(
          'quickSettings.grok.syncOfficialAuthOnSwitchDesc',
          '开启后，默认实例切换 OAuth 账号会写入官方 ~/.grok/auth.json；关闭时使用独立 GROK_HOME。API Key 和多开实例不改写官方登录。',
        )}
      </div>
      <QuickSwitchRow
        style={{ marginTop: 8 }}
        checked={Boolean(config.grok_opencode_auth_overwrite_on_switch)}
        onChange={(event) =>
          saveConfig(
            event.target.checked
              ? { grok_opencode_auth_overwrite_on_switch: true }
              : {
                  grok_opencode_auth_overwrite_on_switch: false,
                  grok_opencode_sync_on_switch: false,
                },
          )
        }
      >
        <span>
          {t(
            'settings.general.grokOpencodeAuthOverwrite',
            '切换 Grok 时覆盖 OpenCode 登录信息',
          )}
        </span>
      </QuickSwitchRow>
      <QuickSwitchRow
        checked={Boolean(config.grok_opencode_sync_on_switch)}
        disabled={!config.grok_opencode_auth_overwrite_on_switch}
        onChange={(event) =>
          saveConfig({ grok_opencode_sync_on_switch: event.target.checked })
        }
      >
        <span>
          {t(
            'settings.general.grokOpencodeRestart',
            '切换 Grok 时自动重启 OpenCode',
          )}
        </span>
      </QuickSwitchRow>
    </div>
  );
}
