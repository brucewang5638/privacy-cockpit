import {
  ClaudeAccount,
  ClaudeClient,
  claudeClientForMode,
  getClaudeAccountDisplayEmail,
  getClaudePlanBadge,
  getClaudeUsage,
} from '../../types/claude';
import * as claudeService from '../../services/claudeService';
import { refreshPlatformActiveAccount } from '../../services/vault/activeAccountStore';
import { CLAUDE_CLIENTS } from '../../services/vault/accountIdentity';
import { createProviderAccountStore } from './createProviderAccountStore';

const CLAUDE_ACCOUNTS_CACHE_KEY = 'agtools.claude.accounts.cache.v2';

// 只有本机配置可唯一匹配的账号才参与“当前账号”刷新。上次选择保留在各端的核对结果中。
export async function readClaudeCurrentIds(accounts: readonly ClaudeAccount[]): Promise<string[]> {
  if (!accounts.length) return [];
  const states = await Promise.all(CLAUDE_CLIENTS.map(refreshPlatformActiveAccount));
  return states.flatMap((state, index) => {
    if (state?.localConfig.status !== 'confirmed') return [];
    const account = accounts.find(row => row.id === state.localConfig.accountId);
    return account && claudeClientForMode(account.auth_mode) === CLAUDE_CLIENTS[index] ? [account.id] : [];
  });
}

async function resolveSingleClaudeIdentity(): Promise<string | null> {
  const ids = await readClaudeCurrentIds(useClaudeAccountStore.getState().accounts);
  return ids.length === 1 ? ids[0] : null;
}

export const useClaudeAccountStore = createProviderAccountStore<ClaudeAccount, ClaudeClient>(
  CLAUDE_ACCOUNTS_CACHE_KEY,
  {
    listAccounts: claudeService.listClaudeAccounts,
    deleteAccount: claudeService.deleteClaudeAccount,
    deleteAccounts: claudeService.deleteClaudeAccounts,
    injectAccount: claudeService.switchClaudeAccount,
    refreshToken: claudeService.refreshClaudeQuota,
    refreshAllTokens: claudeService.refreshAllClaudeQuotas,
    importFromJson: claudeService.importClaudeFromJson,
    exportAccounts: claudeService.exportClaudeAccounts,
    updateAccountTags: claudeService.updateClaudeAccountTags,
  },
  {
    getDisplayEmail: getClaudeAccountDisplayEmail,
    getPlanBadge: getClaudePlanBadge,
    getUsage: (account) => {
      const usage = getClaudeUsage(account);
      return {
        inlineSuggestionsUsedPercent: usage.fiveHourPercentUsed,
        chatMessagesUsedPercent: usage.sevenDayPercentUsed,
      };
    },
  },
  {
    platformId: 'claude_manager',
    acceptEmptyCurrentAccountId: true,
    resolveCurrentAccountId: resolveSingleClaudeIdentity,
    preserveSourceQuota: true,
  },
);
