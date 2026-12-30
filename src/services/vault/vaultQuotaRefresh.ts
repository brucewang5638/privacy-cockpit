import { createStore } from 'zustand/vanilla';
import type { PlatformId } from '../../types/platform';
import type { UnifiedVaultAccount } from './vaultTypes';

export interface QuotaRefreshMethods {
  refreshQuota?: (id: string, target?: 'antigravity' | 'antigravity_ide') => Promise<unknown>;
  refreshToken?: (id: string) => Promise<unknown>;
}

type QuotaState = Pick<UnifiedVaultAccount, 'authStatus' | 'resourceStatus' | 'syncStatus'>;

// 只保留当前进程中的刷新状态。请求失败时，平台可能仍保留上次成功的额度。
export const quotaRefreshState = createStore<Record<string, 'syncing' | 'error'>>(() => ({}));

export async function refreshVaultQuota(
  platform: PlatformId,
  id: string,
  store: QuotaRefreshMethods | undefined,
  readBack: () => QuotaState | undefined,
): Promise<void> {
  const key = `${platform}:${id}`;
  if (quotaRefreshState.getState()[key] === 'syncing') throw new Error('该账号正在刷新，请稍候。');
  quotaRefreshState.setState({ [key]: 'syncing' });
  try {
    // Codex 的第二个参数是选项对象，不能把 Antigravity 客户端名称传给它。
    if (platform === 'antigravity' || platform === 'antigravity_ide') {
      if (!store?.refreshQuota) throw new Error('当前平台不支持单账号额度刷新。');
      await store.refreshQuota(id, platform);
    } else if (platform === 'codex' || platform === 'gemini_desktop') {
      if (!store?.refreshQuota) throw new Error('当前平台不支持单账号额度刷新。');
      await store.refreshQuota(id);
    } else {
      if (!store?.refreshToken) throw new Error('当前平台不支持单账号额度刷新。');
      await store.refreshToken(id);
    }
    // 额度为零也是有效结果。只有接口完成且能回读有效状态时才允许报成功。
    const row = readBack();
    if (!row || row.syncStatus !== 'ok' || row.authStatus !== 'ok' || row.resourceStatus === 'unknown') {
      throw new Error('未能确认最新额度，请检查登录状态和平台支持情况。');
    }
    quotaRefreshState.setState((state) => {
      const next = { ...state };
      delete next[key];
      return next;
    }, true);
  } catch (error) {
    quotaRefreshState.setState({ [key]: 'error' });
    throw error;
  }
}

export function quotaErrorText(platform: PlatformId, error: unknown) {
  const text = error instanceof Error ? error.message : String(error);
  if (/CLI_REQUIRED|CLI_OUTDATED/.test(text)) return '请安装或更新 Antigravity 命令行工具，再刷新额度。';
  if (/CLI_IDENTITY_MISMATCH/.test(text)) return '登录的账号不一致。请核对 Antigravity 里的邮箱。';
  if (/CLI_TIMEOUT/.test(text)) return '查询超时。请检查网络后重试。';
  if (/未授权|重新登录|invalid_grant|AUTH_REQUIRED|unauthorized|401|PENDING_OAUTH|please sign in/i.test(text)) {
    if (
      (platform === 'antigravity' || platform === 'antigravity_ide') &&
      /AUTH_REQUIRED|please sign in/i.test(text)
    ) {
      return '官方 agy CLI 未识别该账号凭据，请点「重新授权」完成官方登录后再刷新额度。';
    }
    return '登录已失效。请重新登录这个账号，再刷新额度。';
  }
  if (/429|too many requests/i.test(text)) return '查询过于频繁，请稍后再试。';
  if (platform === 'antigravity' || platform === 'antigravity_ide') {
    return '未查到 Antigravity 额度。请确认已在官方客户端登录，或点「重新授权」后重试。';
  }
  if (/不支持|正在刷新|未能确认/.test(text)) return text;
  return '额度未更新。请检查网络和登录状态，再点刷新。';
}
