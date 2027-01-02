import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHookModule } from '../../../tests/helpers/reactHookHarness';
import { forecastRemaining } from './quotaTrend';
import type { readQuotaHistory } from './quotaHistory';

const hour = 3_600_000;
const now = Date.UTC(2026, 0, 15, 12);
const samples = [80, 70, 60].map((remaining, i) =>
  ({ observedAt: now - (2 - i) * hour, remaining, resetAt: null }));

test('只用当前周期足够新鲜的连续样本估算，不跨重置和数据空洞', () => {
  const latest = samples[2];
  assert.equal(forecastRemaining(samples, now).until, now + 6 * hour);
  for (const points of [
    samples.slice(1), [...samples, { ...latest, observedAt: now + 1, remaining: 90 }],
    [samples[0], { ...samples[1], remaining: null }, latest],
    [samples[0], samples[1], { ...latest, resetAt: now + hour }],
    samples.map(p => ({ ...p, resetAt: now - 10 })),
  ]) assert.equal(forecastRemaining(points, now + 1).until, null);
  assert.equal(forecastRemaining(samples, now + 3 * hour).until, null);
  assert.equal(forecastRemaining(samples.map(p => ({ ...p, resetAt: now + hour })), now).kind, 'reset');
  assert.equal(forecastRemaining([{ ...latest, remaining: 0 }], now).kind, 'empty');
});

test('Codex 两个窗口分开显示，未知额度不填零，按账号查询本机记录', async () => {
  const calls: unknown[] = [];
  const read = loadHookModule(new URL('./quotaHistory.ts', import.meta.url), {
    '@tauri-apps/api/core': { invoke: async (command: string, args: unknown) => {
      calls.push([command, args]);
      return { points: [
        { observedAt: now - 1000, shortRemaining: null, weeklyRemaining: 77 },
        { observedAt: now - 500, shortRemaining: 0, weeklyRemaining: 70 },
      ] };
    } },
  }).exports.readQuotaHistory as typeof readQuotaHistory;
  const result = await read('codex', 'acct', 7, null, now);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [['get_codex_quota_history',
    { accountId: 'acct', from: now - 168 * hour, to: now, intervalMinutes: 15 }]]);
  assert.equal(result.series.length, 2);
  assert.equal(result.points[0].remaining, null);
  assert.equal(result.points[1].remaining, 0);
  assert.equal((await read('codex', 'acct', 7, 'weekly', now)).points[1].remaining, 70);
});

test('Antigravity IDE 使用同一账号源，Cursor 使用独立来源，未知平台不调用接口', async () => {
  const calls: string[] = [];
  const read = loadHookModule(new URL('./quotaHistory.ts', import.meta.url), {
    '@tauri-apps/api/core': { invoke: async (command: string, args: { platform: string; metric: string }) => {
      calls.push([command, args.platform, args.metric].join('/'));
      return { selected: 'total', series: [{ key: 'total', label: '总计' }], points: samples };
    } },
  }).exports.readQuotaHistory as typeof readQuotaHistory;
  for (const platform of ['antigravity_ide', 'cursor'] as const)
    assert.equal((await read(platform, 'a', 1, 'total', now + 1)).points.length, 3);
  await assert.rejects(read('claude_manager', 'a', 1, null, now));
  assert.deepEqual(calls, ['get_platform_quota_history/antigravity/total', 'get_platform_quota_history/cursor/total']);
});
