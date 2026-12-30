import { useEffect, useRef } from 'react';
import { isTauriRuntime } from '../services/privacyShieldService';
import { useAccountStore } from '../stores/useAccountStore';
import { useCodexAccountStore } from '../stores/useCodexAccountStore';
import { adaptAntigravityAccount, adaptCodexAccount } from '../services/vault/platformAdapters';
import {
  AUTO_WARMUP_CHANGED_EVENT,
  getAutoWarmupEnabled,
  runAutoWarmupPass,
} from '../services/vault/vaultAutoWarmupService';
import type { UnifiedVaultAccount } from '../services/vault/vaultTypes';

const INITIAL_DELAY_MS = 15_000;
const INTERVAL_MS = 10 * 60 * 1000;

/**
 * Monitors Codex & Antigravity accounts in the background while Auto-Warmup is ON.
 * Sends a random short prompt when a quota reset deadline passes, quota refills,
 * or a full 5h/7d window has no active countdown timer yet.
 */
export function useAutoWarmupMonitor(): void {
  const runningRef = useRef(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let disposed = false;
    let initialTimer: number | null = null;
    let intervalTimer: number | null = null;

    const clearTimers = () => {
      if (initialTimer !== null) {
        window.clearTimeout(initialTimer);
        initialTimer = null;
      }
      if (intervalTimer !== null) {
        window.clearInterval(intervalTimer);
        intervalTimer = null;
      }
    };

    const runPass = async () => {
      if (disposed || runningRef.current || !getAutoWarmupEnabled()) return;
      runningRef.current = true;
      try {
        const codexStore = useCodexAccountStore.getState();
        const agyStore = useAccountStore.getState();
        if (codexStore.accounts.length === 0) {
          await codexStore.fetchAccounts().catch(() => {});
        }
        if (agyStore.accounts.length === 0) {
          await agyStore.fetchAccounts().catch(() => {});
        }
        if (disposed || !getAutoWarmupEnabled()) return;

        const nowMs = Date.now();
        const codexItems = useCodexAccountStore
          .getState()
          .accounts.map((raw) => adaptCodexAccount(raw, codexStore.currentAccount?.id ?? null, nowMs));
        const agyItems = useAccountStore
          .getState()
          .accounts.map((raw) => adaptAntigravityAccount(raw, 'antigravity', agyStore.currentAccount?.id ?? null, nowMs));

        const items: UnifiedVaultAccount[] = [...codexItems, ...agyItems];
        if (items.length === 0) return;

        await runAutoWarmupPass(items, {
          nowMs,
          refreshAccount: async (acc) => {
            if (acc.platformId === 'codex') {
              await useCodexAccountStore.getState().refreshQuota(acc.id);
            } else {
              await useAccountStore.getState().refreshQuota(acc.id);
            }
          },
        });
      } finally {
        runningRef.current = false;
      }
    };

    const syncSchedule = () => {
      clearTimers();
      if (!getAutoWarmupEnabled()) return;
      initialTimer = window.setTimeout(() => {
        void runPass();
      }, INITIAL_DELAY_MS);
      intervalTimer = window.setInterval(() => {
        void runPass();
      }, INTERVAL_MS);
    };

    syncSchedule();
    window.addEventListener(AUTO_WARMUP_CHANGED_EVENT, syncSchedule);
    return () => {
      disposed = true;
      clearTimers();
      window.removeEventListener(AUTO_WARMUP_CHANGED_EVENT, syncSchedule);
    };
  }, []);
}
