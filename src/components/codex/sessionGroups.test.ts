import assert from 'node:assert/strict';
import test from 'node:test';
import type { CodexSessionRecord } from '../../types/codex';
import type { InstanceProfile } from '../../types/instance';
import { buildGroups, resolveGroupLabel, sortInstancesForDisplay } from './sessionGroups';
import { formatSessionId, formatTokenStats } from './sessionDisplay';

function record(cwd: string, title: string, updatedAt: number | null, projectName?: string): CodexSessionRecord {
  return { sessionId: title, cwd, title, updatedAt, projectName, locations: [], locationCount: 0 };
}

test('同名项目按完整目录分别聚合，组按最近活动排列，同时间按标题排列', () => {
  const input = [
    record('/a/app', 'z', null, ' '), record('/b/app', 'b', 8, '项目'),
    record('/a/app', 'c', 4, '项目'), record('/a/app', 'a', 4, '别名'),
  ];
  const groups = buildGroups(input);
  assert.deepEqual(groups.map(g => [g.cwd, g.latestUpdatedAt]), [['/b/app', 8], ['/a/app', 4]]);
  assert.equal(groups[1].projectName, '项目');
  assert.deepEqual(groups[1].sessions.map(row => row.title), ['a', 'c', 'z']);
  assert.equal(input[0].title, 'z');
  assert.deepEqual(buildGroups([]), []);
});

test('优先使用客户端项目名，保留根路径并兼容 Windows 目录', () => {
  assert.equal(resolveGroupLabel('/tmp/app', '  实验  '), '实验');
  assert.equal(resolveGroupLabel('D:\\repo\\app\\', '  '), 'app');
  assert.equal(resolveGroupLabel('/'), '/');
});

test('默认实例始终排在首位，缺失启动时间按零处理，不改变原顺序', () => {
  const rows: InstanceProfile[] = [1, 3, 2].map(n => ({
    id: String(n), name: String(n), userDataDir: '', extraArgs: '', createdAt: n,
    running: false, isDefault: n === 2, lastLaunchedAt: n === 3 ? null : 5,
  }));
  assert.deepEqual(sortInstancesForDisplay(rows, 'createdAt', 'asc').map(r => r.id), ['2', '1', '3']);
  assert.deepEqual(sortInstancesForDisplay(rows, 'lastLaunchedAt', 'desc').map(r => r.id), ['2', '1', '3']);
  assert.deepEqual(sortInstancesForDisplay(rows, 'lastLaunchedAt', 'asc').map(r => r.id), ['2', '3', '1']);
  assert.deepEqual(rows.map(r => r.id), ['1', '3', '2']);
});

test('只有总用量时不显示零输入输出，短标识保留原文', () => {
  const stats = { sessionId: 's', inputTokens: 0, outputTokens: 0, totalTokens: 1200 };
  assert.equal(formatTokenStats(stats), '1.2K tokens');
  assert.equal(formatTokenStats({ ...stats, inputTokens: 1_000_000, outputTokens: 100 }), '1.0M / 100 tokens');
  assert.equal(formatTokenStats({ ...stats, totalTokens: 0 }), '');
  assert.equal(formatTokenStats(), '');
  assert.equal(formatSessionId('123456789012345678'), '123456789012345678');
  assert.equal(formatSessionId('1234567890123456789'), '12345678...456789');
});
