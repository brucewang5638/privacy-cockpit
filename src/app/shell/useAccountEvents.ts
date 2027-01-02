import { subscribeTauriEvent } from '../../utils/tauriEventListener';
import { useEffect, useRef } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke } from '@tauri-apps/api/core';
import { isPageAvailable } from '../../types/navigation';
import { isPlatformAvailable } from '../../types/platform';
import { refreshAfterAntigravityDeletion, useAccountStore } from '../../stores/accounts/useAccountStore';
import { useCodexAccountStore } from '../../stores/accounts/useCodexAccountStore';
import { useCursorAccountStore } from '../../stores/accounts/useCursorAccountStore';
import { useGeminiAccountStore } from '../../stores/accounts/useGeminiAccountStore';
import { getAntigravityRuntimeTarget } from '../../utils/antigravityRuntimeTarget';
import {
  ACCOUNTS_CHANGED_EVENT,
  CURRENT_ACCOUNT_CHANGED_EVENT,
  type AccountSyncEventPayload,
  emitAccountsChanged,
  isAntigravityDeletionRefresh,
} from '../../utils/accountSyncEvents';

// 托盘和跨窗口刷新共用账号状态，保留各平台的后台刷新策略。
export function useAccountEvents() {
  const trayRefreshInFlightRef = useRef(false);
  useEffect(() => {

    const refreshTasks = [
      {
        command: 'refresh_current_quota',
        errorMessage: 'Failed to refresh Antigravity IDE quotas:',
      },
      {
        command: 'refresh_current_codex_quota',
        errorMessage: 'Failed to refresh Codex quotas:',
      },
      {
        command: 'refresh_all_claude_quotas',
        errorMessage: 'Failed to refresh Claude quotas:',
      },
      {
        command: 'refresh_all_github_copilot_tokens',
        errorMessage: 'Failed to refresh GitHub Copilot quotas:',
      },
      {
        command: 'refresh_all_windsurf_tokens',
        errorMessage: 'Failed to refresh Devin quotas:',
      },
      {
        command: 'refresh_all_kiro_tokens',
        errorMessage: 'Failed to refresh Kiro quotas:',
      },
      {
        command: 'refresh_all_cursor_tokens',
        errorMessage: 'Failed to refresh Cursor:',
      },
      {
        command: 'refresh_all_grok_accounts',
        errorMessage: 'Failed to refresh Grok:',
      },
      {
        command: 'refresh_all_codebuddy_tokens',
        errorMessage: 'Failed to refresh CodeBuddy:',
      },
      {
        command: 'refresh_all_codebuddy_cn_tokens',
        errorMessage: 'Failed to refresh CodeBuddy CN:',
      },
      {
        command: 'refresh_all_qoder_tokens',
        errorMessage: 'Failed to refresh Qoder:',
      },
      {
        command: 'refresh_all_qoder_cn_tokens',
        errorMessage: 'Failed to refresh Qoder CN:',
      },
      {
        command: 'refresh_all_zcode_accounts',
        errorMessage: 'Failed to refresh ZCode:',
      },
      {
        command: 'refresh_all_t3code_accounts',
        errorMessage: 'Failed to refresh T3 Code:',
      },
      {
        command: 'refresh_all_trae_tokens',
        errorMessage: 'Failed to refresh Trae:',
      },
      {
        command: 'refresh_all_workbuddy_tokens',
        errorMessage: 'Failed to refresh WorkBuddy:',
      },
      {
        command: 'refresh_all_workbuddy_ai_tokens',
        errorMessage: 'Failed to refresh WorkBuddy AI:',
      },
      {
        command: 'refresh_all_minimax_code_tokens',
        errorMessage: 'Failed to refresh MiniMax Code:',
      },
      ...(isPlatformAvailable('gemini_desktop')
        ? [{
            command: 'refresh_all_gemini_desktop_accounts',
            errorMessage: 'Failed to refresh Gemini Desktop:',
          }]
        : []),
      {
        command: 'refresh_all_zed_tokens',
        errorMessage: 'Failed to refresh Zed:',
      },
    ] as const;

    return subscribeTauriEvent('tray:refresh_quota', async () => {
      if (trayRefreshInFlightRef.current) {
        return;
      }
      trayRefreshInFlightRef.current = true;

      try {
        await Promise.all(
          refreshTasks.map(({ command, errorMessage }) =>
            invoke(command, command === 'refresh_current_quota'
              ? { runtimeTarget: getAntigravityRuntimeTarget() }
              : undefined).catch((error) => {
              console.error(errorMessage, error);
            }),
          ),
        );
      } finally {
        trayRefreshInFlightRef.current = false;
      }
    });
  }, []);
  useEffect(() => subscribeTauriEvent<string>('accounts:refresh', ({ payload }) => {
    if (isAntigravityDeletionRefresh(payload)) {
      void refreshAfterAntigravityDeletion().then(() =>
        emitAccountsChanged({ platformId: 'antigravity', reason: 'delete' }),
      );
    }
  }), []);

  useEffect(() => subscribeTauriEvent('cursor:index-recovered', () => {
    void useCursorAccountStore.getState().fetchAccounts();
  }), []);
  useEffect(() => subscribeTauriEvent<AccountSyncEventPayload>(ACCOUNTS_CHANGED_EVENT, ({ payload }) => {
    if (payload?.platformId === 'gemini_desktop' && isPageAvailable('gemini-desktop') && payload.sourceWindowLabel !== getCurrentWindow().label) {
      void useGeminiAccountStore.getState().fetchAccounts(true);
    }
    if (payload?.platformId === 'antigravity' && payload.reason === 'wakeup-quota-refresh') {
      void useAccountStore.getState().fetchAccounts({ background: true });
    }
    if (payload?.platformId === 'codex' && payload.reason === 'model-catalog-refresh') {
      void useCodexAccountStore.getState().fetchAccounts();
    }
  }), []);

  useEffect(() => subscribeTauriEvent<AccountSyncEventPayload>(CURRENT_ACCOUNT_CHANGED_EVENT, ({ payload }) => {
    if (payload?.platformId === 'gemini_desktop' && isPageAvailable('gemini-desktop') && payload.sourceWindowLabel !== getCurrentWindow().label) {
      void useGeminiAccountStore.getState().fetchCurrentAccountId();
    }
  }), []);
}
