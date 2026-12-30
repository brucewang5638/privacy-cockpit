import test from 'node:test';
import assert from 'node:assert/strict';
import { quotaErrorText, refreshVaultQuota } from './vaultQuotaRefresh';

const ok = { syncStatus: 'ok', resourceStatus: 'healthy', authStatus: 'ok' } as const;

test('刷新使用各平台的真实方法，Antigravity 两种客户端保留各自的范围', async () => {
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
});

test('重复点击不会并发查询同一账号，失败后可以重试', async () => {
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => { finish = resolve; });
  const store = { refreshQuota: () => wait };
  const first = refreshVaultQuota('codex', 'repeat', store, () => ok);
  await assert.rejects(refreshVaultQuota('codex', 'repeat', store, () => ok), /正在刷新/);
  finish();
  await first;
  await refreshVaultQuota('codex', 'repeat', store, () => ok);
});
