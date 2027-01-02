import type { PlatformId } from '../types/platform';
import { readStoredPrivacyProfile, useAccountPrivacyStore, type AccountPrivacyProfile } from '../stores/privacy/useAccountPrivacyStore';
import { isTauriRuntime, listAccountEgressPolicies, saveAccountEgressPolicy } from './privacyShieldService';

type Policy = Pick<AccountPrivacyProfile, 'networkPolicy' | 'useCustomProxy' | 'proxyUrl' | 'telemetryBlocked'>;

// 选中迁移与完整备份使用相同的核对方式。禁止将掩码作为密码写回或清掉目标电脑的保险库凭据。
export async function restoreAccountPolicy(platformId: PlatformId, accountId: string, accountLabel: string, policy: Policy) {
  const { networkPolicy, useCustomProxy, telemetryBlocked } = policy;
  const proxyUrl = policy.proxyUrl.trim();
  if (proxyUrl.includes('@') || !['standard', 'dedicated_egress'].includes(networkPolicy) ||
      typeof useCustomProxy !== 'boolean' || typeof telemetryBlocked !== 'boolean') throw Error('账号策略不完整');
  const desktop = isTauriRuntime();
  if (desktop) {
    const read = async () => (await listAccountEgressPolicies()).find(row =>
      row.platformId === platformId && row.accountId === accountId);
    if ((await read())?.hasCredentials) throw Error('需确认本机代理凭据');
    const saved = await saveAccountEgressPolicy({ platformId, accountId, accountLabel, networkPolicy, useCustomProxy, proxyUrl });
    for (const row of [saved, await read()]) {
      if (!row || row.accountId !== accountId || row.platformId !== platformId ||
          row.networkPolicy !== networkPolicy || row.useCustomProxy !== useCustomProxy ||
          row.hasCredentials || row.proxyHostUrl !== proxyUrl) throw Error('账号网络配置复核失败');
    }
  }
  // 新电脑需要重新验证实际出口。旧 IP 和测试结果不能用作本机证据。
  useAccountPrivacyStore.getState().updateProfile(platformId, accountId, accountLabel, {
    networkPolicy, useCustomProxy, proxyUrl, telemetryBlocked,
    lastTestOk: undefined, lastTestedAt: undefined, lastTestedIp: undefined, lastTestError: undefined,
    lastTestedLatencyMs: undefined, clientConnectionVerified: false,
  });
  if (desktop) {
    const stored = readStoredPrivacyProfile(platformId, accountId);
    if (!stored || stored.telemetryBlocked !== telemetryBlocked || stored.proxyUrl !== proxyUrl ||
        stored.networkPolicy !== networkPolicy || stored.useCustomProxy !== useCustomProxy ||
        stored.clientConnectionVerified !== false || stored.lastTestedIp) throw Error('隐私偏好未保存');
  }
}
