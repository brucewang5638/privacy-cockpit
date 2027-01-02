import assert from 'node:assert/strict';
import test from 'node:test';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { useSelfPrivacyStore } from './useSelfPrivacyStore';

function setupTauriWindow() {
  const storage = new Map<string, string>();
  const mockWindow = Object.assign(new EventTarget(), {
    __TAURI_INTERNALS__: {},
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
      get length() { return storage.size; },
      key: (index: number) => [...storage.keys()][index] ?? null,
    },
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: mockWindow });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: mockWindow.localStorage });
}

test('self privacy defaults fail-closed and treats Rust backend as authoritative source', async (t) => {
  setupTauriWindow();
  t.after(() => {
    clearMocks();
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'localStorage');
  });

  // Defaults must be false (fail-closed)
  assert.equal(useSelfPrivacyStore.getState().basicUsageStatsEnabled, false);
  assert.equal(useSelfPrivacyStore.getState().localSemanticAnalysisEnabled, false);

  let backendEnabled = true;
  let failWrite = false;
  mockIPC((cmd, args) => {
    if (cmd === 'privacy_get_consent') {
      return {
        basicUsageStatsEnabled: backendEnabled,
        localSemanticEnabled: backendEnabled,
        updatedAt: 1,
        consentState: 'configured',
      };
    }
    if (cmd === 'privacy_set_consent') {
      if (failWrite) throw new Error('disk read-only');
      const payload = args as { basicUsageStatsEnabled: boolean; localSemanticEnabled: boolean };
      backendEnabled = payload.basicUsageStatsEnabled;
      return {
        basicUsageStatsEnabled: payload.basicUsageStatsEnabled,
        localSemanticEnabled: payload.localSemanticEnabled,
        updatedAt: 2,
        consentState: 'configured',
      };
    }
    throw new Error(`Unexpected IPC command: ${cmd}`);
  });

  await useSelfPrivacyStore.getState().hydrateConsentFromBackend();
  assert.equal(useSelfPrivacyStore.getState().basicUsageStatsEnabled, true);
  assert.equal(useSelfPrivacyStore.getState().consentHydrated, true);

  // Write failure when pausing: MUST NOT ignore error, MUST keep paused locally and surface error.
  failWrite = true;
  const pauseRes = await useSelfPrivacyStore.getState().setConsentPref('basicUsageStatsEnabled', false);
  assert.equal(pauseRes.ok, false);
  assert.match(pauseRes.error ?? '', /disk read-only/);
  assert.equal(useSelfPrivacyStore.getState().basicUsageStatsEnabled, false);
  assert.match(useSelfPrivacyStore.getState().consentError ?? '', /disk read-only/);

  // Write failure when enabling: MUST refuse to flip to enabled.
  const enableFailRes = await useSelfPrivacyStore.getState().setConsentPref('basicUsageStatsEnabled', true);
  assert.equal(enableFailRes.ok, false);
  assert.equal(useSelfPrivacyStore.getState().basicUsageStatsEnabled, false);

  // Write succeeds: state reflects backend.
  failWrite = false;
  const enableOkRes = await useSelfPrivacyStore.getState().setConsentPref('basicUsageStatsEnabled', true);
  assert.equal(enableOkRes.ok, true);
  assert.equal(useSelfPrivacyStore.getState().basicUsageStatsEnabled, true);
  assert.equal(useSelfPrivacyStore.getState().consentError, null);

  // Unified one-click toggle flips both flags together and fails closed on error.
  const unifiedOff = await useSelfPrivacyStore.getState().setUnifiedLocalAnalytics(false);
  assert.equal(unifiedOff.ok, true);
  assert.equal(useSelfPrivacyStore.getState().basicUsageStatsEnabled, false);
  assert.equal(useSelfPrivacyStore.getState().localSemanticAnalysisEnabled, false);

  failWrite = true;
  const unifiedOnFail = await useSelfPrivacyStore.getState().setUnifiedLocalAnalytics(true);
  assert.equal(unifiedOnFail.ok, false);
  assert.equal(useSelfPrivacyStore.getState().basicUsageStatsEnabled, false);
  assert.equal(useSelfPrivacyStore.getState().localSemanticAnalysisEnabled, false);

  failWrite = false;
  const unifiedOn = await useSelfPrivacyStore.getState().setUnifiedLocalAnalytics(true);
  assert.equal(unifiedOn.ok, true);
  assert.equal(useSelfPrivacyStore.getState().basicUsageStatsEnabled, true);
  assert.equal(useSelfPrivacyStore.getState().localSemanticAnalysisEnabled, true);
});

test('清除统计界面缓存不会读取原始对话或调用索引删除，保留账号、授权和无关偏好', ctx => {
  setupTauriWindow();
  const calls: string[] = [];
  mockIPC(cmd => { calls.push(cmd); });
  ctx.after(clearMocks);
  for (const key of ['songsong.profile_recent', 'agtools.antigravity.token_usage.range.v1',
    'songsong.account_privacy.v2', 'consent', 'chat']) localStorage.setItem(key, 'kept');
  assert.equal(useSelfPrivacyStore.getState().clearLocalProfilingData(), 2);
  assert.equal(localStorage.getItem('songsong.profile_recent'), null);
  assert.equal(localStorage.getItem('agtools.antigravity.token_usage.range.v1'), null);
  for (const key of ['songsong.account_privacy.v2', 'consent', 'chat']) assert.equal(localStorage.getItem(key), 'kept');
  assert.deepEqual(calls, []);
  assert.equal(useSelfPrivacyStore.getState().clearLocalProfilingData(), 0);
});
