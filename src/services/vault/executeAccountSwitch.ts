import type { FingerprintApplyOutcome, LocalConfigStatus } from '../privacyShieldService';
import type { PlatformActiveAccountState, UnifiedVaultAccount } from './vaultTypes';
import { evaluateFlagshipSwitchConfirmation } from './switchUiFeedback';

export interface AccountSwitchResult {
  accountStatus: 'confirmed' | 'unconfirmed' | 'failed';
  deviceOutcome: FingerprintApplyOutcome | 'disabled' | 'unsupported';
  localConfigStatus: LocalConfigStatus;
  restartRequired: boolean;
  message: string;
  isWarning: boolean;
  errorCode?: string;
}

interface SwitchActions {
  switchClient(): Promise<void>;
  verify?: () => Promise<PlatformActiveAccountState | null | undefined>;
  syncDevice(): Promise<Omit<AccountSwitchResult, 'accountStatus'>>;
}

// 客户端决定是否启动。切换只执行一次，后续核对或可选的设备设置失败都不能重放切号。
export async function executeAccountSwitch(
  target: Pick<UnifiedVaultAccount, 'id' | 'platformId'>,
  actions: SwitchActions,
): Promise<AccountSwitchResult> {
  await actions.switchClient();
  if (actions.verify) {
    // 写入完成后读回异常只代表结果未知。不得重放切号或把原始路径、凭据显示给用户。
    let refreshed: Awaited<ReturnType<typeof actions.verify>>;
    try {
      refreshed = await actions.verify();
    } catch {
      return {
        accountStatus: 'unconfirmed', deviceOutcome: 'skipped', localConfigStatus: 'unreadable',
        restartRequired: false, isWarning: true, errorCode: 'SWITCH_READBACK_FAILED',
        message: '切号操作已执行，暂时无法读取客户端登录状态。请先重新核对当前账号，再继续发送。',
      };
    }
    const check = evaluateFlagshipSwitchConfirmation(refreshed, target.id);
    if (!check.confirmed) {
      if (target.platformId === 'codex') throw new Error(check.message);
      return {
        accountStatus: 'unconfirmed', deviceOutcome: 'skipped', localConfigStatus: 'not_checked',
        restartRequired: true, message: check.message, isWarning: true,
        errorCode: check.errorCode ?? 'SWITCH_UNCONFIRMED',
      };
    }
  }
  try {
    return { accountStatus: 'confirmed', ...await actions.syncDevice() };
  } catch {
    return {
      accountStatus: 'confirmed', deviceOutcome: 'failed', localConfigStatus: 'unreadable',
      restartRequired: false, isWarning: true, errorCode: 'FINGERPRINT_SYNC_FAILED',
      message: '账号已切换，设备编号未能完成核对或写入。请在设备编号页检查。',
    };
  }
}
