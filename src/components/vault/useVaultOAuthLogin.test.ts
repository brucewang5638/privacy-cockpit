import assert from 'node:assert/strict';
import test from 'node:test';
import { deferred, loadHookModule, settlePromises } from '../../../tests/helpers/reactHookHarness';

function setup() {
  const cancelled: string[] = [];
  const callback = deferred<void>();
  const refreshed = deferred<void>();
  const errors: string[] = [];
  const reports: unknown[] = [];
  const busy: boolean[] = [];
  const starts: string[] = [];
  const harness = loadHookModule(new URL('./useVaultOAuthLogin.ts', import.meta.url), {
    '../../services/vault/vaultOAuthService': {
      getOAuthPlatformsForScope: () => [{ id: 'claude_manager' }],
      normalizeOAuthPlatformId: (id: string) => id,
      getGlobalOAuthBrowserMode: () => 'default',
      async startVaultOAuthSession(platformId: string, opts: { claudeClient: string }) {
        starts.push(opts.claudeClient);
        return { platformId, loginId: String(starts.length), completionMode: 'manual_confirm' };
      },
      async completeVaultOAuthSession() { return { label: 'test@example.test' }; },
      async cancelVaultOAuthSession(session: { loginId: string }) { cancelled.push(session.loginId); },
      submitVaultOAuthCallback: () => callback.promise,
    },
  });
  harness.render(() => harness.exports.useVaultOAuthLogin({
    scopeAgent: 'claude_manager', platformId: 'claude_manager', reauthTarget: null,
    setError: (error: string | null) => { if (error) errors.push(error); },
    setBusy: (value: boolean) => busy.push(value),
    onComplete: (report: unknown) => reports.push(report),
    onAfterImport: () => refreshed.promise,
  }));
  return { ...harness, cancelled, errors, starts, callback, refreshed, reports, busy };
}

test('切换到 Code 后，旧 Desktop 回调失败不会覆盖新登录', async () => {
  const h = setup();
  await h.flush().handleOAuthLaunch();
  h.flush().setOauthCallbackInput('previous');
  const previous = h.flush().handleOAuthCallbackSubmit();
  await h.flush().cancelActiveOAuth();
  h.flush().setClaudeClient('claude_code');
  await h.flush().handleOAuthLaunch();
  h.flush().setOauthCallbackInput('current');
  h.callback.reject(new Error('stale'));
  await previous;
  assert.deepEqual(h.errors, []);
  assert.deepEqual(h.starts, ['claude_desktop', 'claude_code']);
  assert.equal(h.flush().oauthCallbackInput, 'current');
  assert.deepEqual(h.cancelled, ['1']);
  h.unmount();
  assert.deepEqual(h.cancelled, ['1', '2']);
});

test('登录后刷新期间关闭向导，迟到结果不能重新打开报告或锁住按钮', async () => {
  const h = setup();
  await h.flush().handleOAuthLaunch();
  const completing = h.flush().handleOAuthManualConfirm();
  await settlePromises();
  await h.flush().cancelActiveOAuth();
  h.refreshed.resolve();
  await completing;
  assert.deepEqual(h.reports, []);
  assert.equal(h.busy[h.busy.length - 1], false);
  h.unmount();
});
