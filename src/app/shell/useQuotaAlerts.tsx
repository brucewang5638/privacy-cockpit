import { claudeLabel, claudeRecommendationClient } from '../../services/vault/accountIdentity';
import { refreshPlatformActiveAccount } from '../../services/vault/activeAccountStore';
import { useWorkbuddyAiAccountStore } from '../../stores/accounts/useWorkbuddyAiAccountStore';
import { subscribeTauriEvent } from '../../utils/tauriEventListener';
import { useEffect, useState } from 'react';
import { QuotaAlertSettingsDialog } from './QuotaAlertSettingsDialog';
import { useTranslation } from 'react-i18next';
import { type Page } from '../../types/navigation';
import { isPrivacyModeEnabledByDefault, maskSensitiveValue } from '../../utils/privacy';
import { useGlobalModal } from '../../hooks/useGlobalModal';
import { useAccountStore } from '../../stores/accounts/useAccountStore';
import { useCodexAccountStore } from '../../stores/accounts/useCodexAccountStore';
import { useClaudeAccountStore } from '../../stores/accounts/useClaudeAccountStore';
import { useGitHubCopilotAccountStore } from '../../stores/accounts/useGitHubCopilotAccountStore';
import { useWindsurfAccountStore } from '../../stores/accounts/useWindsurfAccountStore';
import { useKiroAccountStore } from '../../stores/accounts/useKiroAccountStore';
import { useCursorAccountStore } from '../../stores/accounts/useCursorAccountStore';
import { useGrokAccountStore } from '../../stores/accounts/useGrokAccountStore';
import { useCodebuddyAccountStore } from '../../stores/accounts/useCodebuddyAccountStore';
import { useCodebuddyCnAccountStore } from '../../stores/accounts/useCodebuddyCnAccountStore';
import { useQoderAccountStore } from '../../stores/accounts/useQoderAccountStore';
import { useQoderCnAccountStore } from '../../stores/accounts/useQoderCnAccountStore';
import { useTraeAccountStore } from '../../stores/accounts/useTraeAccountStore';
import { useWorkbuddyAccountStore } from '../../stores/accounts/useWorkbuddyAccountStore';
import { useMinimaxCodeAccountStore } from '../../stores/accounts/useMinimaxCodeAccountStore';
import { useZedAccountStore } from '../../stores/accounts/useZedAccountStore';
import {
  getQuotaAlertPlatformLabel,
  getQuotaAlertQuickSettingsType,
  getQuotaAlertTargetPage,
  normalizeQuotaAlertPlatform,
  type QuotaAlertPayload,
  type QuotaAlertPlatform,
} from '../navigation/pageRouting';

const accountStores = {
  antigravity: useAccountStore,
  codex: useCodexAccountStore,
  claude: useClaudeAccountStore,
  github_copilot: useGitHubCopilotAccountStore,
  windsurf: useWindsurfAccountStore,
  kiro: useKiroAccountStore,
  cursor: useCursorAccountStore,
  grok: useGrokAccountStore,
  codebuddy: useCodebuddyAccountStore,
  codebuddy_cn: useCodebuddyCnAccountStore,
  qoder: useQoderAccountStore,
  qoder_cn: useQoderCnAccountStore,
  trae: useTraeAccountStore,
  workbuddy_ai: useWorkbuddyAiAccountStore,
  workbuddy: useWorkbuddyAccountStore,
  minimaxcode: useMinimaxCodeAccountStore,
  zed: useZedAccountStore,
} satisfies Record<QuotaAlertPlatform, unknown>;

// 显式挂载设置，避免导航到未监听旧事件的页面后丢失用户操作。
export function useQuotaAlerts(setPage: (page: Page) => void) {
  const { t } = useTranslation();
  const { showModal, closeModal } = useGlobalModal();
  const [settings, setSettings] = useState<{
    platform: NonNullable<ReturnType<typeof getQuotaAlertQuickSettingsType>>;
    label: string;
  } | null>(null);
  useEffect(() => {
    return subscribeTauriEvent<QuotaAlertPayload>('quota:alert', (event) => {
      const payload = event.payload;
      const currentAccountId = payload?.current_account_id || payload?.accountId;
      if (!payload || !currentAccountId) {
        return;
      }

      const privacyMode = isPrivacyModeEnabledByDefault();
      const platform = normalizeQuotaAlertPlatform(payload.platform);
      const recommendationClient = () => claudeRecommendationClient(
        useClaudeAccountStore.getState().accounts, currentAccountId,
        payload.recommended_account_id ?? '', payload.platform,
      );
      const client = platform === 'claude' ? recommendationClient() : null;
      const checkInVault = platform === 'claude' && !client;
      const platformLabel = client ? claudeLabel(client) : getQuotaAlertPlatformLabel(platform, t);
      const settingsType = getQuotaAlertQuickSettingsType(payload.platform);
      const currentEmail = payload.current_email || payload.email || '';
      const maskedCurrentEmail = maskSensitiveValue(currentEmail, privacyMode);
      const maskedRecommendedEmail = !checkInVault && payload.recommended_email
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
          ...(settingsType ? [{
            id: 'quota-alert-open-settings',
            label: t('quotaAlert.modal.openSettings', '调整预警设置'),
            variant: 'secondary' as const,
            autoClose: false,
            onClick: () => {
              closeModal();
              setSettings({ platform: settingsType, label: platformLabel });
            },
          }] : []),
          ...(hasRecommendation
            ? [{
                id: 'quota-alert-switch',
                label: checkInVault ? '去 Claude 核对账号' : t('quotaAlert.modal.switchNow', '快捷切号到 {{email}}', {
                  email: maskedRecommendedEmail,
                }),
                variant: 'primary' as const,
                autoClose: false,
                onClick: async () => {
                  try {
                    const targetAccountId = payload.recommended_account_id as string;
                    if (platform === 'claude') {
                      // 弹窗可能滞留到下次切号。身份已变化或无法核对时，只返回统一入口。
                      if (client && recommendationClient() === client) {
                        const state = await refreshPlatformActiveAccount(client);
                        if (state?.localConfig.status === 'confirmed' && state.localConfig.accountId === currentAccountId) {
                          await useClaudeAccountStore.getState().switchAccount(targetAccountId, client);
                        }
                      }
                    } else {
                      await accountStores[platform].getState().switchAccount(targetAccountId);
                    }
                    setPage(getQuotaAlertTargetPage(platform));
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
  }, [closeModal, setPage, showModal, t]);

  return settings && (
    <QuotaAlertSettingsDialog key={settings.platform} {...settings} onClose={() => setSettings(null)} />
  );
}
