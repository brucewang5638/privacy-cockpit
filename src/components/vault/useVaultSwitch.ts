import { accountKeyForClient, clientLabel, type ActiveStates } from '../../services/vault/accountIdentity';
import { useRef, useState } from 'react';
import type { PlatformId } from '../../types/platform';
import { displayError } from '../../utils/displayError';
import { buildSwitchPreflightPlan, type SwitchPreflightPlan } from '../../services/vault/switchPreflightModel';
import { resolveSwitchUiFeedback, type SwitchBannerState, type SwitchNoticeState } from '../../services/vault/switchUiFeedback';
import { restartPlatformClient, supportsClientRestart } from '../../services/vault/vaultClientRestartService';
import type { AccountSwitchResult } from '../../services/vault/executeAccountSwitch';
import type { UnifiedVaultAccount } from '../../services/vault/vaultTypes';

export function useVaultSwitch(options: {
  items: UnifiedVaultAccount[];
  activeStates: ActiveStates;
  labelFor: (platformId: PlatformId) => string;
  fingerprintSyncEnabled: boolean;
  blocked: boolean;
  switchTo: (item: UnifiedVaultAccount) => Promise<AccountSwitchResult>;
  refreshFingerprints: () => Promise<void>;
  setNotice: (notice: SwitchNoticeState | null) => void;
}) {
  const [switching, setSwitching] = useState(false);
  const [switchBanner, setSwitchBanner] = useState<SwitchBannerState | null>(null);
  const [preflightPlan, setPlan] = useState<SwitchPreflightPlan | null>(null);
  const pending = useRef(false);
  const { setNotice } = options;

  function requestSwitchAccount(item: UnifiedVaultAccount) {
    if (pending.current || options.blocked || switchBanner?.restarting) return;
    // 所有平台都先核对。没有身份探测能力的平台保留未知项。
    setPlan(buildSwitchPreflightPlan({
      targetAccount: item, platformLabel: clientLabel(item, options.labelFor(item.platformId)),
      activeState: options.activeStates[accountKeyForClient(item)],
      fingerprintSyncEnabled: options.fingerprintSyncEnabled,
    }));
  }

  async function confirmSwitch() {
    if (!preflightPlan || pending.current || options.blocked) return;
    setPlan(null);
    const target = preflightPlan.targetAccount;
    const item = options.items.find(row => row.platformId === target.platformId && row.id === target.id);
    if (!item || item.label !== target.label || item.claudeClient !== target.claudeClient ||
        options.fingerprintSyncEnabled !== preflightPlan.fingerprintSyncEnabled) {
      setNotice({ text: '账号或设置已变化，请重新选择并核对。', error: true });
      return;
    }
    pending.current = true;
    setSwitching(true);
    setNotice(null);
    setSwitchBanner(null);
    try {
      const result = await options.switchTo(item);
      await options.refreshFingerprints();
      const feedback = resolveSwitchUiFeedback({
        result, platformId: item.platformId, platformLabel: preflightPlan.platformLabel,
        accountLabel: item.label, supportsRestart: supportsClientRestart(item.platformId),
      });
      setSwitchBanner(feedback.banner);
      const notice = feedback.notice;
      setNotice(item.claudeClient && notice && !notice.error && result.accountStatus === 'confirmed'
        ? { ...notice, confirmedClient: { key: item.claudeClient, id: item.id } }
        : notice);
    } catch (error) {
      setNotice({ text: displayError(error), error: true });
    } finally {
      pending.current = false;
      setSwitching(false);
    }
  }

  async function handleRestartAfterSwitch() {
    if (!switchBanner || switchBanner.restarting || pending.current) return;
    pending.current = true;
    const target = switchBanner;
    setSwitchBanner({ ...target, restarting: true, restarted: false });
    try {
      await restartPlatformClient(target.platformId);
      setSwitchBanner(prev => prev && { ...prev, restarting: false, restarted: true });
      setNotice({ text: `已重启 ${target.platformLabel}。` });
    } catch (error) {
      setSwitchBanner(prev => prev && { ...prev, restarting: false });
      setNotice({ text: `重启 ${target.platformLabel} 失败，${displayError(error)}`, error: true });
    } finally {
      pending.current = false;
    }
  }

  return { switching, switchBanner, preflightPlan, requestSwitchAccount, confirmSwitch,
    cancelSwitch: () => setPlan(null), dismissBanner: () => setSwitchBanner(null), handleRestartAfterSwitch };
}
