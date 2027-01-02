import assert from 'node:assert/strict';
import test from 'node:test';
import { loadHookModule, deferred } from '../../tests/helpers/reactHookHarness';

test('预热仅提交选中的账号、批次和短问候，单账号失败不抹掉其他结果', async () => {
  const calls: unknown[] = [];
  const h = loadHookModule(new URL('./codexWakeupService.ts', import.meta.url), {
    '@tauri-apps/api/core': {
      async invoke(command: string, args: unknown) {
        calls.push([command, args]);
        return {
          runId: 'r', runtime: { available: true, checkedAt: 100 }, successCount: 1, failureCount: 1,
          records: [
            { accountId: 'a', success: true },
            { accountId: 'b', success: false, error: 'missing' },
          ],
        };
      },
    },
  });
  const result = await h.exports.testCodexWakeup(['a', 'b'], 'r', 'Reply with only OK.');
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['codex_wakeup_test', { accountIds: ['a', 'b'], runId: 'r', prompt: 'Reply with only OK.' }],
  ]);
  assert.equal(result.records[0].account_id, 'a');
  assert.equal(result.records[1].error, 'missing');
  assert.equal(result.success_count, 1);
  assert.equal(result.failure_count, 1);
});

test('同一平台共用运行环境检查，强制复查不得被旧响应清掉', async () => {
  const calls: unknown[] = [];
  const first = deferred<boolean>();
  const forced = deferred<boolean>();
  const h = loadHookModule(new URL('../components/codex/AcpRuntimeHelp.tsx', import.meta.url), {
    '@tauri-apps/api/core': {
      invoke(command: string, args: { force: boolean }) {
        calls.push([command, args]);
        return args.force ? forced.promise : first.promise;
      },
    },
    '../antigravity/AntigravityCliInstallGuide': {},
    '../../services/antigravityCliInstallService': {},
    '../../utils/acpRuntime': {},
    '@tauri-apps/plugin-opener': {},
  });
  const probe = h.exports.checkAcpRuntime;
  const initial = probe('antigravity');
  assert.equal(probe('antigravity'), initial);
  const latest = probe('antigravity', true);
  first.resolve(false);
  assert.equal(await initial, false);
  assert.equal(probe('antigravity'), latest);
  forced.resolve(true);
  assert.equal(await latest, true);
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    ['codex_acp_runtime_ready', { platform: 'antigravity', force: false }],
    ['codex_acp_runtime_ready', { platform: 'antigravity', force: true }],
  ]);
});

test('预热某个账号失败后继续处理其他账号，不读取全局模型列表', async () => {
  const calls: string[] = [];
  const h = loadHookModule(new URL('./vault/vaultWarmupService.ts', import.meta.url), {
    '@tauri-apps/api/core': {
      async invoke(command: string, args: { accountId: string }) {
        assert.equal(command, 'warmup_antigravity_account');
        calls.push(args.accountId);
        if (args.accountId === 'first') throw new Error('no model');
      },
    },
    '../codexWakeupService': {},
  });
  const result = await h.exports.warmupVaultAccounts([
    { id: 'first', platformId: 'antigravity_ide', label: 'a@example.test' },
    { id: 'second', platformId: 'antigravity', label: 'b@example.test' },
  ]);
  assert.deepEqual(calls, ['first', 'second']);
  assert.equal(result.succeeded, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.succeededItems[0].id, 'second');
});
