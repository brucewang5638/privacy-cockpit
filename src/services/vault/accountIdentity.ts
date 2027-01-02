import { claudeClientForMode, type ClaudeAccount, type ClaudeClient } from '../../types/claude';
import type { PlatformId } from '../../types/platform';
import type { PlatformActiveAccountState, UnifiedVaultAccount } from './vaultTypes';

export const CLAUDE_CLIENTS = ['claude_code', 'claude_desktop'] as const;
export type ActiveAccountKey = PlatformId | ClaudeClient;
export type ActiveStates = Partial<Record<ActiveAccountKey, PlatformActiveAccountState>>;
type Target = Pick<UnifiedVaultAccount, 'platformId' | 'claudeClient'>;

export const FLAGSHIP_ACTIVE_PLATFORMS: readonly ActiveAccountKey[] = [
  'codex', 'claude_manager', ...CLAUDE_CLIENTS, 'antigravity', 'antigravity_ide',
];

export function isFlagshipActivePlatform(pid: ActiveAccountKey): boolean {
  return FLAGSHIP_ACTIVE_PLATFORMS.includes(pid);
}

export function clientKeys(platform: PlatformId): readonly ActiveAccountKey[] {
  return platform === 'claude_manager' ? CLAUDE_CLIENTS : [platform];
}

export function accountKeyForClient(item: Target): ActiveAccountKey {
  return item.platformId === 'claude_manager' && item.claudeClient ? item.claudeClient : item.platformId;
}

export function claudeLabel(client: ClaudeClient): string {
  return client === 'claude_code' ? 'Claude Code' : 'Claude Desktop';
}

export function clientLabel(item: Target, fallback = 'Claude'): string {
  return item.claudeClient ? claudeLabel(item.claudeClient) : fallback;
}

// 账号中心共用列表；客户端身份、上次选择和运行中进程是不同证据，不能相互补位。
export function accountIdentity(item: Target & { id: string }, states: ActiveStates, storeSelected: string | null) {
  const key = accountKeyForClient(item);
  const state = key === 'claude_manager' ? undefined : states[key];
  const verifiedPlatform = isFlagshipActivePlatform(key);
  const status = state?.localConfig.status ?? (verifiedPlatform ? 'not_checked' : 'unsupported');
  const selected = state?.selectedAccountId ?? (item.platformId === 'claude_manager' ? null : storeSelected);
  return {
    active: verifiedPlatform
      ? status === 'confirmed' && state?.localConfig.accountId === item.id
      : storeSelected === item.id,
    selectedInApp: selected === item.id,
    localIdentityStatus: status,
  };
}

// 预警来自旧事件时也要校验来源和目标。客户端不明时只能引导用户回账号中心。
export function claudeRecommendationClient(
  accounts: readonly Pick<ClaudeAccount, 'id' | 'auth_mode'>[],
  currentId: string, targetId: string, source?: string,
): ClaudeClient | null {
  const current = accounts.find(account => account.id === currentId);
  const target = accounts.find(account => account.id === targetId);
  if (!current || !target || currentId === targetId) return null;
  const client = claudeClientForMode(current.auth_mode);
  if (client !== claudeClientForMode(target.auth_mode)) return null;
  if (source === 'claude_desktop' && client !== source) return null;
  if ((source === 'claude_code' || source === 'claude-cli') && client !== 'claude_code') return null;
  return client;
}
