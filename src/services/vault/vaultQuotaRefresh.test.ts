import test from 'node:test';
import assert from 'node:assert/strict';
import {
  quotaErrorText,
  quotaRefreshState,
  refreshVaultQuota,
  resetQuotaRefreshStateForTests,
} from './vaultQuotaRefresh';

const ok = { syncStatus: 'ok', resourceStatus: 'healthy', authStatus: 'ok' } as const;

test('刷新使用各平台的真实方法，Antigravity 两种客户端保留各自的范围', async () => {
  resetQuotaRefreshStateForTests();
  const calls: unknown[][] = [];
  const store = {
    refreshQuota: async (...args: unknown[]) => { calls.push(['quota', ...args]); },
    refreshToken: async (...args: unknown[]) => { calls.push(['token', ...args]); },
  };
  for (const platform of ['codex', 'antigravity', 'antigravity_ide', 'gemini_desktop', 'claude_manager'] as const) {
    await refreshVaultQuota(platform, 'a', store, () => ok);
  }
  assert.deepEqual(calls, [
    ['quota', 'a'], ['quota', 'a', 'antigravity'], ['quota', 'a', 'antigravity_ide'],
    ['quota', 'a'], ['token', 'a'],
  ]);
});

test('未接入、请求失败、回读缺失或仍为旧数据时不能报告刷新成功', async () => {
  resetQuotaRefreshStateForTests();
  const refreshQuota = async () => undefined;
  await assert.rejects(refreshVaultQuota('codex', 'a', {}, () => ok), /不支持/);
  await assert.rejects(refreshVaultQuota('codex', 'a', { refreshQuota: async () => { throw Error('timeout'); } }, () => ok), /timeout/);
  for (const row of [undefined, { ...ok, syncStatus: 'error' }, { ...ok, syncStatus: 'stale' },
    { ...ok, resourceStatus: 'unknown' }, { ...ok, authStatus: 'reauth_required' }] as const) {
    await assert.rejects(refreshVaultQuota('codex', 'a', { refreshQuota }, () => row), /未能确认/);
  }
  await refreshVaultQuota('codex', 'a', { refreshQuota }, () => ({ ...ok, resourceStatus: 'exhausted' }));
});

test('额度错误给出具体可行的下一步，不显示平台错误码', () => {
  assert.match(quotaErrorText('antigravity', 'Account error: ANTIGRAVITY_QUOTA_CLI_FAILED'), /重新授权/);
  assert.match(quotaErrorText('antigravity_ide', 'ANTIGRAVITY_QUOTA_CLI_OUTDATED'), /更新/);
  assert.match(quotaErrorText('codex', new Error('401 unauthorized')), /重新登录/);
  assert.match(quotaErrorText('codex', '429'), /稍后/);
  assert.match(quotaErrorText('codex', '未取得最新额度数据，当前仅显示历史缓存。'), /未取得最新额度/);
});

test('重复点击合并为单次后端查询，失败后可以重试', async () => {
  resetQuotaRefreshStateForTests();
  let calls = 0;
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => { finish = resolve; });
  const store = {
    refreshQuota: () => {
      calls += 1;
      return wait;
    },
  };
  const first = refreshVaultQuota('codex', 'repeat', store, () => ok);
  const second = refreshVaultQuota('codex', 'repeat', store, () => ok);
  finish();
  const [r1, r2] = await Promise.all([first, second]);
  assert.equal(calls, 1, 'duplicate click must coalesce into one backend request');
  assert.equal(r1.outcome, 'succeeded');
  assert.equal(r2.outcome, 'deduped');

  // After completion, retrying triggers a fresh call cleanly.
  await refreshVaultQuota('codex', 'repeat', { refreshQuota: async () => undefined }, () => ok);
  assert.equal(quotaRefreshState.getState()['codex:repeat']?.status, 'succeeded');
});
