import { invoke } from '@tauri-apps/api/core';
import { quotaAlertFields, type GeneralConfig } from '../components/quickSettingsPlatform';
import type { getQuotaAlertQuickSettingsType } from '../app/navigation/pageRouting';

export type QuotaSettingsTarget = NonNullable<ReturnType<typeof getQuotaAlertQuickSettingsType>>;
export type QuotaPreferences = { enabled: boolean; primary: string; weekly?: string };

function fields(platform: QuotaSettingsTarget) {
  const keys = quotaAlertFields(platform);
  return {
    enabled: keys.quotaAlertEnabledKey,
    primary: platform === 'codex' ? 'codex_quota_alert_primary_threshold' : keys.quotaAlertThresholdKey,
    weekly: platform === 'codex' ? 'codex_quota_alert_secondary_threshold' : undefined,
  } as const;
}

export async function readQuotaPreferences(platform: QuotaSettingsTarget): Promise<QuotaPreferences> {
  const config = await invoke<GeneralConfig>('get_general_config');
  const key = fields(platform);
  if (typeof config[key.enabled] !== 'boolean' || !Number.isInteger(config[key.primary])
      || (key.weekly && !Number.isInteger(config[key.weekly]))) {
    throw Error('没有读到此平台的预警设置，请重试。');
  }
  return {
    enabled: config[key.enabled],
    primary: String(config[key.primary]),
    weekly: key.weekly ? String(config[key.weekly]) : undefined,
  };
}

export function validThreshold(value: string) {
  return /^\d{1,3}$/.test(value) && Number(value) <= 100;
}

export async function saveQuotaPreferences(
  platform: QuotaSettingsTarget, previous: QuotaPreferences, next: QuotaPreferences,
) {
  const key = fields(platform);
  const updates: Partial<GeneralConfig> = {};
  // 仅提交本轮改过的字段，撤销时同样只回写这些字段。
  if (next.enabled !== previous.enabled) updates[key.enabled] = next.enabled;
  if (next.enabled || next.primary !== previous.primary || next.weekly !== previous.weekly) {
    if (!validThreshold(next.primary) || (key.weekly && !validThreshold(next.weekly ?? ''))) {
      throw Error('预警阈值需要填写 0 到 100 的整数。');
    }
    if (Number(previous.primary) !== Number(next.primary)) updates[key.primary] = Number(next.primary);
    if (key.weekly && Number(previous.weekly) !== Number(next.weekly)) {
      updates[key.weekly] = Number(next.weekly);
    }
  }
  if (!Object.keys(updates).length) return;
  await invoke('patch_general_config', { updates });
  window.dispatchEvent(new Event('config-updated'));
}
