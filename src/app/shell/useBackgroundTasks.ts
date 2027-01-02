import { startMfaRecovery } from '../../services/mfaRecoveryService';
import { useSelfPrivacyStore } from '../../stores/privacy/useSelfPrivacyStore';
import { subscribeTauriEvent } from '../../utils/tauriEventListener';
import { useEffect } from 'react';
import { useAutoRefresh } from '../../hooks/useAutoRefresh';
import { listenForCodebuddyRateLimitQueries } from '../../utils/workbuddyLogLimits';
import { useCodexQuotaSync } from '../../hooks/useCodexQuotaSync';
import { useCodebuddyCnAccountSync } from '../../hooks/useCodebuddyCnAccountSync';
import { useCodexAccountStore } from '../../stores/accounts/useCodexAccountStore';
import { useAutoWarmupMonitor } from '../../hooks/useAutoWarmupMonitor';
import { initializeAntigravityWakeupState } from '../../services/antigravityWakeupStateService';
import { runAutoBackupCycle } from '../../services/scheduledBackupService';
import { hydrateUserMemory } from '../../utils/userMemory';
import { getWorkbuddyAutoCheckinConfigAsync, stageWorkbuddyAutoCheckinLegacyLogs } from '../../services/workbuddyAutoCheckinService';
import { getMinimaxCodeAutoCheckinConfigAsync } from '../../services/minimaxCodeAutoCheckinService';
import { getTraeAutoCheckinConfigAsync } from '../../services/traeAutoCheckinService';
import { type WakeupTaskResultPayload } from '../navigation/pageRouting';

// 主窗口只启动一次，切页时不重复恢复代理、刷新或启动备份定时器。
export function useBackgroundTasks() {
  useEffect(() => {
    void Promise.resolve().then(() => startMfaRecovery())
      .then(() => import('../../services/apiKeyFunVault'))
      .then(({ initializeApiKeyFunVault }) => initializeApiKeyFunVault())
      .catch(() => console.warn('[Storage] Could not initialize saved credentials'));
    void hydrateUserMemory().catch(error => console.warn('[User memory]', error));
    void Promise.resolve().then(() => useSelfPrivacyStore.getState().hydrateConsentFromBackend())
      .catch(error => console.warn('[Privacy consent]', error));
  }, []);

  // 冷启动：根据用户配置自动恢复 Codex 代理接管状态
  useEffect(() => {
    void useCodexAccountStore.getState().restoreActiveTakeoverIfNeeded();
  }, []);

  // 启用自动刷新 hook
  useAutoRefresh();
  useCodexQuotaSync();
  useCodebuddyCnAccountSync();
  useAutoWarmupMonitor();
  useEffect(listenForCodebuddyRateLimitQueries, []);

  useEffect(() => {
    void initializeAntigravityWakeupState().catch((error) => {
      console.error('唤醒任务状态初始化失败:', error);
    });
  }, []);

  useEffect(() => {
    const AUTO_BACKUP_STARTUP_DELAY_MS = 5 * 60 * 1000;
    const AUTO_BACKUP_POLL_INTERVAL_MS = 60 * 60 * 1000;
    let startupTimerId: number | undefined;
    let intervalId: number | undefined;
    let inFlight = false;

    const checkAutoBackup = async () => {
      if (inFlight) {
        return;
      }
      inFlight = true;
      try {
        await runAutoBackupCycle();
      } catch (error) {
        console.warn('[AutoBackup] 定期备份执行失败:', error);
      } finally {
        inFlight = false;
      }
    };

    startupTimerId = window.setTimeout(() => {
      void checkAutoBackup();
      intervalId = window.setInterval(() => {
        void checkAutoBackup();
      }, AUTO_BACKUP_POLL_INTERVAL_MS);
    }, AUTO_BACKUP_STARTUP_DELAY_MS);

    return () => {
      if (startupTimerId !== undefined) {
        window.clearTimeout(startupTimerId);
      }
      if (intervalId !== undefined) {
        window.clearInterval(intervalId);
      }
    };
  }, []);

  // 启动时把可读的旧 WebView 签到配置交给后台调度器。
  useEffect(() => {
    void getWorkbuddyAutoCheckinConfigAsync();
    void stageWorkbuddyAutoCheckinLegacyLogs().catch(() => {});
    void getMinimaxCodeAutoCheckinConfigAsync();
    void getTraeAutoCheckinConfigAsync();
  }, []);
  useEffect(() => {

    const handleWakeupResult = (payload: WakeupTaskResultPayload) => {
      if (!payload || typeof payload.taskId !== 'string') return;

      window.dispatchEvent(new CustomEvent('wakeup-task-result', { detail: payload }));
    };

    return subscribeTauriEvent<WakeupTaskResultPayload>('wakeup://task-result', (event) => {
      handleWakeupResult(event.payload);
    });
  }, []);
}
