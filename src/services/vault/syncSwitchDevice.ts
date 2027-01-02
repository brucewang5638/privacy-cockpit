import { useSelfPrivacyStore } from '../../stores/privacy/useSelfPrivacyStore';
import { applyAccountFingerprint, generateAccountFingerprint, listAccountFingerprints } from '../privacyShieldService';
import { normalizeFingerprintPlatform } from './vaultAccountPrivacySummary';
import type { AccountSwitchResult } from './executeAccountSwitch';
import type { UnifiedVaultAccount } from './vaultTypes';

export async function syncSwitchDevice(item: UnifiedVaultAccount): Promise<Omit<AccountSwitchResult, 'accountStatus'>> {
  const enabled = useSelfPrivacyStore.getState().syncFingerprintOnAccountSwitch;
  const target = normalizeFingerprintPlatform(item.platformId);
  if (!enabled || !target) {
    return {
      deviceOutcome: enabled ? 'unsupported' : 'disabled',
      localConfigStatus: enabled ? 'unsupported' : 'not_checked',
      restartRequired: false, message: '', isWarning: false,
    };
  }
  // 只复用当前客户端和当前账号的编号，保留已有的显式开关和平台限制。
  const profiles = await listAccountFingerprints();
  if (!profiles.some(profile => profile.accountKey === target + ':' + item.id)) {
    await generateAccountFingerprint(target, item.id, item.label);
  }
  const result = await applyAccountFingerprint(target, item.id, [target]);
  const deviceOutcome = result.outcome ?? (
    result.updatedFiles.length > 0 && result.skippedTargets.length === 0 ? 'written' : 'skipped'
  );
  const localConfigStatus = result.localConfigStatus ?? 'not_checked';
  if (deviceOutcome === 'written' || deviceOutcome === 'already_matched') {
    return {
      deviceOutcome, localConfigStatus, restartRequired: true, isWarning: false,
      message: deviceOutcome === 'written'
        ? '已切换账号，并写入本机设备编号。如果客户端正在运行，请重启后继续使用。'
        : '已切换账号，本机设备编号配置已一致，无需重复写入。',
    };
  }
  return {
    deviceOutcome, localConfigStatus, restartRequired: false, isWarning: true,
    errorCode: deviceOutcome === 'conflict' ? 'FINGERPRINT_CONFLICT' : 'FINGERPRINT_NOT_WRITTEN',
    message: deviceOutcome === 'conflict'
      ? '账号已切换，但本机设备编号复核发现冲突或外部修改，请重新检查。'
      : '账号已切换，但本次未确认写入设备编号，请在设备编号页查看。',
  };
}
