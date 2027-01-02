import type { ClaudeClient } from '../../types/claude';
import type { ActiveStates } from './accountIdentity';
import type { PlatformId } from '../../types/platform';
import type { AccountSwitchResult } from './executeAccountSwitch';
import type { PlatformActiveAccountState } from './vaultTypes';
import { maskAccountLabel, maskEmailsInText } from '../../utils/privacy';

export const REQUEST_SUPERSEDED_REASON_CODE = 'REQUEST_SUPERSEDED';

export interface SwitchConfirmationDecision {
  confirmed: boolean;
  allowFingerprintSync: boolean;
  errorCode?: string;
  message: string;
}

/**
 * Unified 5-state switch confirmation policy shared across service & UI.
 * Fingerprint sync is strictly forbidden unless local config is confirmed to
 * match the target account ID.
 */
export function evaluateFlagshipSwitchConfirmation(
  refreshed: PlatformActiveAccountState | null | undefined,
  targetAccountId: string,
): SwitchConfirmationDecision {
  if (!refreshed) {
    return {
      confirmed: false,
      allowFingerprintSync: false,
      errorCode: 'SWITCH_UNCONFIRMED',
      message: '切换结果未确认。请核对客户端当前登录账号。',
    };
  }
  const lc = refreshed.localConfig;
  if (lc.reasonCode === REQUEST_SUPERSEDED_REASON_CODE) {
    return {
      confirmed: false,
      allowFingerprintSync: false,
      errorCode: REQUEST_SUPERSEDED_REASON_CODE,
      message: '等待最新核验：已有更新的账号状态检查正在进行，本次未同步设备编号。',
    };
  }
  if (lc.status === 'confirmed' && lc.accountId === targetAccountId) {
    return {
      confirmed: true,
      allowFingerprintSync: true,
      message: '本机配置已匹配',
    };
  }
  if (lc.status === 'conflict') {
    return {
      confirmed: false,
      allowFingerprintSync: false,
      errorCode: lc.reasonCode ?? 'ACCOUNT_IDENTITY_CONFLICT',
      message: lc.detail || '请核对当前账号：检测到多个纳管账号同时匹配本机配置。',
    };
  }
  if (lc.status === 'read_error') {
    return {
      confirmed: false,
      allowFingerprintSync: false,
      errorCode: lc.reasonCode ?? 'ACCOUNT_IDENTITY_READ_ERROR',
      message: lc.detail || '暂时无法确认：读取本机登录配置失败。',
    };
  }
  return {
    confirmed: false,
    allowFingerprintSync: false,
    errorCode: lc.reasonCode ?? 'SWITCH_UNCONFIRMED',
    message: lc.detail || '切换结果未确认：本机账号与目标账号不一致或尚未完成核对。',
  };
}

export interface SwitchBannerState {
  platformId: PlatformId;
  platformLabel: string;
  accountLabel: string;
  extraNote?: string;
  restarting?: boolean;
  restarted?: boolean;
}

export interface SwitchNoticeState {
  text: string;
  error?: boolean;
  confirmedClient?: { key: ClaudeClient; id: string };
}

// 后续核对可能已经退出、换号或读不到登录态，不能继续展示旧的绿色成功提示。
export function visibleSwitchNotice(notice: SwitchNoticeState | null, states: ActiveStates) {
  const target = notice?.confirmedClient;
  if (!target) return notice;
  const config = states[target.key]?.localConfig;
  return config?.status === 'confirmed' && config.accountId === target.id ? notice : null;
}

export interface SwitchUiFeedback {
  banner: SwitchBannerState | null;
  notice: SwitchNoticeState | null;
}

/**
 * Pure UI feedback resolver ensuring a green success banner and an
 * unconfirmed/conflict warning NEVER render at the same time.
 */
export function resolveSwitchUiFeedback(args: {
  result: AccountSwitchResult;
  platformId: PlatformId;
  platformLabel: string;
  accountLabel: string;
  maskedAccountLabel?: string;
  supportsRestart: boolean;
}): SwitchUiFeedback {
  const { result, platformId, platformLabel, accountLabel, maskedAccountLabel, supportsRestart } = args;
  const safeAccountLabel = maskedAccountLabel || maskAccountLabel(accountLabel);
  const safeMessage = maskEmailsInText(result.message);

  if (result.accountStatus !== 'confirmed') {
    return {
      banner: null,
      notice: {
        text: safeMessage || '切换结果未确认，请核对当前账号。',
        error: true,
      },
    };
  }

  if (supportsRestart) {
    return {
      banner: {
        platformId,
        platformLabel,
        accountLabel: safeAccountLabel,
        extraNote: result.isWarning ? undefined : safeMessage || undefined,
      },
      notice: result.isWarning && safeMessage
        ? { text: safeMessage, error: true }
        : null,
    };
  }

  if (safeMessage) {
    return {
      banner: null,
      notice: { text: safeMessage, error: result.isWarning },
    };
  }

  return {
    banner: null,
    notice: { text: `已切换到「${safeAccountLabel}」（${platformLabel}）。` },
  };
}
